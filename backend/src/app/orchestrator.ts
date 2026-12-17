import { computeLandedCost } from "../pricing/landedCostEngine";
import { formatMinor } from "../pricing/money";
import { rankOffers, toVendorPriceOffers } from "../pricing/offerRanker";
import { buildOffer, fnv1a } from "../providers/helpers";
import type { ProviderRegistry } from "../providers/registry";
import { resolveSku, type ResolvedSku } from "../resolver/skuResolver";
import { assertSafePublicUrl } from "../resolver/scrapeUtils";
import type { PostgresRunStore, StoredOfferInput } from "../store/postgresRunStore";
import type {
  BakeoffStage,
  BakeoffSummaryResponse,
  CaptureRequest,
  CaptureResponse,
  ConfigurationPatch,
  CurrencyCode,
  EscalationKind,
  Market,
  OrderDetailResponse,
  Phase,
  RawVendorOffer,
  ShoppingProfile,
} from "../types/contracts";
import { CHAIN_WINDOW_SEC, MARKET_CURRENCY } from "../types/contracts";
import type { Clock, FetchLike } from "../types/ports";
import type { LandedCostBreakdown } from "../types/contracts";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function hexToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function newId(prefix: string): string {
  return `${prefix}_${hexToken()}`;
}

function asMarket(value: string): Market {
  return value === "US" || value === "GB" || value === "AU" ? value : "AU";
}

export class Orchestrator {
  constructor(
    readonly store: PostgresRunStore,
    readonly registry: ProviderRegistry,
    readonly clock: Clock,
    readonly fetchFn: FetchLike,
  ) {}

  nowSec(): number {
    return Math.floor(this.clock.nowMs() / 1000);
  }

  async detail(userID: string, runID: string): Promise<OrderDetailResponse> {
    await this.expireIfNeeded(userID, runID);
    const detail = await this.store.getOrderDetail(userID, runID);
    if (detail === null) throw new ApiError(404, "not_found", "That order was not found.");
    return detail;
  }

  async expireIfNeeded(userID: string, runID: string): Promise<void> {
    const run = await this.store.getRun(userID, runID);
    if (run === null) return;
    const now = this.nowSec();
    if (run.phase === "awaitingConfirm" && run.awaitingConfirmDeadlineEpochSec !== null && run.awaitingConfirmDeadlineEpochSec <= now) {
      await this.store.expireAwaitingConfirmHold(userID, runID, now);
      await this.store.appendTimelineEvent(runID, { stepKey: "expired", title: "Hold expired", detail: "The confirm window ended at no cost.", state: "cancelled" });
    }
    if (run.phase === "undoWindow" && run.undoDeadlineEpochSec !== null && run.undoDeadlineEpochSec <= now) {
      if (run.dryRun) await this.completeCheckout(userID, runID, ["undoWindow"]);
      else {
        await this.store.transitionPhase({
          userID,
          runID,
          fromPhases: ["undoWindow"],
          toPhase: "awaitingConfirm",
          patch: { undoDeadlineEpochSec: null, subtitle: "Confirm buy to continue. Live checkout is not connected yet." },
        });
      }
    }
  }

  async tick(): Promise<void> {
    const now = this.nowSec();
    const awaiting = await this.store.listExpiredAwaitingConfirm(now, 50);
    const undo = await this.store.listExpiredUndoWindows(now, 50);
    for (const run of [...awaiting, ...undo]) {
      await this.expireIfNeeded(run.userID, run.runID);
    }
    const due = await this.store.listRunsDueForRotation(now, 20);
    for (const state of due) {
      const run = await this.store.getRunByID(state.runID);
      if (run === null) continue;
      await this.store.advanceRotation({
        userID: run.userID,
        runID: run.runID,
        expectedGeneration: state.chainGeneration,
        nextCycleStartedAtEpochSec: now,
        nextChainWindowEndsAtEpochSec: now + CHAIN_WINDOW_SEC,
      });
    }
  }

  async capture(userID: string, body: CaptureRequest): Promise<CaptureResponse> {
    const profile = await this.store.getOrCreateProfile(userID);
    if (body.imageBase64 && !(await this.store.hasAiConsent(userID))) {
      throw new ApiError(412, "consent_required", "AI consent is needed before a screenshot can be sent.");
    }
    if (!body.imageBase64 && !body.sourceURL) {
      throw new ApiError(400, "missing_content", "Add a screenshot, photo, or product link.");
    }
    const ocrText = (body.ocrBlocks ?? []).map((block) => block.text).join("\n");
    const resolved = await resolveSku(this.registry, {
      sourceURL: body.sourceURL,
      imageBase64: body.imageBase64,
      ocrText,
      ocrBlocks: body.ocrBlocks,
      gtins: body.gtins ?? [],
      hint: body.onDeviceHint,
      market: asMarket(profile.countryCode),
      fetchPage: (url) => this.fetchPublicPage(url),
    });
    if (resolved.classification === "digital_in_app_content" && resolved.candidates.length === 0) {
      throw new ApiError(422, "digital_goods_not_supported", "PressBuy only buys physical goods and services used outside the app.");
    }
    const runID = body.runID?.trim() || newId("run");
    try {
      return await this.captureInto(userID, runID, body, profile);
    } catch (err) {
      if (err instanceof ApiError) throw err;
      await this.store.transitionToFailed(userID, runID, { subtitle: "Capture failed" }).catch(() => null);
      throw err;
    }
  }

  private async captureInto(userID: string, runID: string, body: CaptureRequest, profile: ShoppingProfile): Promise<CaptureResponse> {
    const ocrText = (body.ocrBlocks ?? []).map((block) => block.text).join("\n");
    const resolved = await resolveSku(this.registry, {
      sourceURL: body.sourceURL,
      imageBase64: body.imageBase64,
      ocrText,
      ocrBlocks: body.ocrBlocks,
      gtins: body.gtins ?? [],
      hint: body.onDeviceHint,
      market: asMarket(profile.countryCode),
      fetchPage: (url) => this.fetchPublicPage(url),
    });
    if (resolved.classification === "digital_in_app_content" && resolved.candidates.length === 0) {
      throw new ApiError(422, "digital_goods_not_supported", "PressBuy only buys physical goods and services used outside the app.");
    }
    await this.store.createRun({
      runID,
      userID,
      walletAuthToken: hexToken(),
      triggerSource: body.triggerSource ?? "in_app",
      thumbnailFilename: body.thumbnailFilename ?? "",
      phase: "scanning",
      brandName: resolved.brand ?? "PressBuy",
      gtin14: resolved.gtin14,
      baseMpn: resolved.baseMpn,
      title: resolved.title,
      subtitle: "Finding sellers and the landed total",
      screenshotAspectRatio: body.screenshotAspectRatio ?? null,
      productImageURL: resolved.productImageURL,
      dryRun: profile.dryRunCheckout,
      checkoutChannel: profile.dryRunCheckout ? "dry_run" : "crossmint",
      paymentSummary: profile.maskedPaymentSummary,
      shippingSummary: profile.shippingSummary,
      currencyCode: profile.currencyCode,
      candidates: JSON.parse(JSON.stringify(resolved.candidates)) as never,
      capture: { ocrText, sourceURL: body.sourceURL ?? null, market: profile.countryCode, gtins: [...(body.gtins ?? [])] },
      chainWindowEndsAtEpochSec: this.nowSec() + CHAIN_WINDOW_SEC,
    });
    await this.store.appendTimelineEvent(runID, { stepKey: "captured", title: "Captured", detail: resolved.title, state: "completed" });
    await this.recordBakeoff(userID, runID, resolved, profile, body.imageBase64, ocrText);

    if (resolved.candidates.length > 1) {
      await this.store.transitionToNeedsAction(userID, runID, "disambiguate", {
        title: `${resolved.candidates.length} items on screen`,
        subtitle: "Choose which item you meant.",
      });
      await this.store.appendTimelineEvent(runID, { stepKey: "disambiguate", title: "Pick the item", detail: "Several items were found.", state: "current" });
    } else {
      await this.priceAndRoute(userID, runID, resolved, profile);
    }
    const detail = await this.detail(userID, runID);
    return {
      runID,
      contentState: detail.contentState,
      attributes: { runID, chainGeneration: detail.loopholeWindow.currentGeneration, thumbnailFilename: detail.thumbnailFilename },
      candidates: detail.candidates,
    };
  }

  private async fetchPublicPage(url: string): Promise<string | null> {
    try {
      const safe = assertSafePublicUrl(url);
      const response = await this.fetchFn(safe.toString(), { headers: { accept: "text/html,application/json" } });
      if (!response.ok) return null;
      const text = await response.text();
      return text.slice(0, 400_000);
    } catch {
      return null;
    }
  }

  private async recordBakeoff(
    userID: string,
    runID: string,
    resolved: ResolvedSku,
    profile: ShoppingProfile,
    imageBase64: string | undefined,
    ocrText: string,
  ): Promise<void> {
    const attempts = await this.registry.scoreCapture({
      title: resolved.title,
      market: asMarket(profile.countryCode),
      imageBase64,
      ocrText,
      gtin: resolved.gtin14,
      mpn: resolved.baseMpn,
      brand: resolved.brand,
      postalCode: profile.postalCode,
    });
    for (const attempt of attempts) {
      await this.store.recordBakeoffAttempt({
        id: `${runID}:${attempt.stage}:${attempt.providerId}`,
        runID,
        stage: attempt.stage,
        providerId: attempt.providerId,
        live: attempt.live,
        ok: attempt.ok,
        errorCode: attempt.errorCode,
        latencyMs: attempt.latencyMs,
        costMicroUsd: attempt.costMicros,
        resolvedIdentity: attempt.resolvedIdentity,
        bestLandedTotalMinor: attempt.bestLandedTotalMinor,
        offerCount: attempt.offerCount,
        createdAtEpochSec: this.nowSec(),
      });
    }
    void userID;
  }

  private comparisonOffers(resolved: ResolvedSku, profile: ShoppingProfile): RawVendorOffer[] {
    const market = asMarket(profile.countryCode);
    const currency = MARKET_CURRENCY[market];
    const seed = fnv1a(`${resolved.title}|${resolved.gtin14 ?? ""}`);
    const base = resolved.sourcePriceMinor ?? 1800 + (seed % 9000);
    const canonical = resolved.canonicalCheckoutUrl && resolved.canonicalCheckoutUrl.startsWith("https://")
      ? resolved.canonicalCheckoutUrl
      : `https://merchant.example/products/${seed.toString(36)}`;
    const domesticOrigin = market;
    const crossOrigin = market === "AU" ? "US" : "AU";
    return [
      buildOffer({
        providerId: "pressbuy_compare",
        vendorName: market === "AU" ? "JB Hi-Fi" : market === "GB" ? "John Lewis" : "Best Buy",
        canonicalCheckoutUrl: canonical,
        title: resolved.title,
        brand: resolved.brand,
        gtin: resolved.gtin14,
        mpn: resolved.baseMpn,
        currency,
        priceStandardMinor: base,
        shippingMinor: 0,
        originCountry: domesticOrigin,
        sellerTier: "authorized_domestic",
        estimatedDelivery: "2-4 days",
      }, market, 0),
      buildOffer({
        providerId: "pressbuy_compare",
        vendorName: "Marketplace seller",
        canonicalCheckoutUrl: `${canonical}?seller=marketplace`,
        title: resolved.title,
        brand: resolved.brand,
        gtin: resolved.gtin14,
        mpn: resolved.baseMpn,
        currency,
        priceStandardMinor: base + 450,
        shippingMinor: 790,
        originCountry: domesticOrigin,
        sellerTier: "marketplace_3p",
        estimatedDelivery: "4-7 days",
      }, market, 1),
      buildOffer({
        providerId: "pressbuy_compare",
        vendorName: crossOrigin === "US" ? "US importer" : "AU exporter",
        canonicalCheckoutUrl: `${canonical}?seller=import`,
        title: resolved.title,
        brand: resolved.brand,
        gtin: resolved.gtin14,
        mpn: resolved.baseMpn,
        currency,
        priceStandardMinor: Math.max(900, base - 600),
        shippingMinor: 1800,
        originCountry: crossOrigin,
        sellerTier: "cross_border_grey",
        estimatedDelivery: "8-14 days",
      }, market, 2),
      buildOffer({
        providerId: "pressbuy_compare",
        vendorName: "Bundle outlet",
        canonicalCheckoutUrl: `${canonical}?seller=bundle`,
        title: `${resolved.title} Pack of 4`,
        brand: resolved.brand,
        gtin: resolved.gtin14,
        mpn: resolved.baseMpn,
        currency,
        priceStandardMinor: base * 3,
        shippingMinor: 0,
        originCountry: domesticOrigin,
        sellerTier: "authorized_domestic",
        estimatedDelivery: "3-5 days",
      }, market, 3),
    ];
  }

  private async priceAndRoute(userID: string, runID: string, resolved: ResolvedSku, profile: ShoppingProfile, titleOverride?: string): Promise<void> {
    const market = asMarket(profile.countryCode);
    const sku = titleOverride ? { ...resolved, title: titleOverride } : resolved;
    const liveOffers = await this.registry.fetchCatalogOffers({
      gtin: sku.gtin14,
      mpn: sku.baseMpn,
      brand: sku.brand,
      title: sku.title,
      market,
      postalCode: profile.postalCode,
    });
    const offers = liveOffers.length > 0 ? [...liveOffers] : this.comparisonOffers(sku, profile);
    const fx = await this.registry.fetchFx();
    const tax = market === "US" ? await this.registry.fetchUsTax(profile.postalCode, offers[0]?.priceStandardMinor ?? 10000) : null;
    const spread = profile.cardFxSpreadPpm;
    const ranked = rankOffers(offers, {
      destMarket: market,
      postalCode: profile.postalCode,
      includeClubPricing: profile.includeClubPricing,
      cardFxSpreadPpm: spread,
      fx,
      usTaxRuleOverride: tax,
      targetPackCount: 1,
      allowBundles: false,
      allowNonNew: false,
      selectedOfferId: null,
      referenceGtin14: sku.gtin14,
      referenceBaseMpn: sku.baseMpn,
    });
    const selectable = [...ranked.domesticAuthorized, ...ranked.domestic3p, ...ranked.crossBorder];
    const chosen = selectable[0] ?? ranked.quarantined[0];
    const selectedId = chosen?.offer.offerId ?? null;
    const reranked = rankOffers(offers, {
      destMarket: market,
      postalCode: profile.postalCode,
      includeClubPricing: profile.includeClubPricing,
      cardFxSpreadPpm: spread,
      fx,
      usTaxRuleOverride: tax,
      targetPackCount: 1,
      allowBundles: false,
      allowNonNew: false,
      selectedOfferId: selectedId,
      referenceGtin14: sku.gtin14,
      referenceBaseMpn: sku.baseMpn,
    });
    const wire = toVendorPriceOffers(reranked, {
      destMarket: market,
      postalCode: profile.postalCode,
      includeClubPricing: profile.includeClubPricing,
      cardFxSpreadPpm: spread,
      fx,
      usTaxRuleOverride: tax,
      targetPackCount: 1,
      allowBundles: false,
      allowNonNew: false,
      selectedOfferId: selectedId,
      referenceGtin14: sku.gtin14,
      referenceBaseMpn: sku.baseMpn,
    });
    const stored: StoredOfferInput[] = wire.map((offer) => {
      const source = offers.find((item) => item.offerId === offer.id);
      return {
        offerID: `${runID}:${offer.id}`,
        partitionBucket: offer.bucket,
        sellerTier: offer.sellerTier,
        vendorName: offer.vendorName,
        canonicalCheckoutUrl: offer.canonicalCheckoutUrl,
        affiliateOutboundUrl: offer.affiliateOutboundUrl,
        originCountry: offer.originCountry,
        currencyCode: MARKET_CURRENCY[market],
        priceSourceUsed: offer.priceSourceUsed,
        itemFobMinor: source?.priceStandardMinor ?? offer.landedTotalMinor,
        shippingMinor: source?.shippingMinor ?? 0,
        customsDutyMinor: 0,
        taxGstVatMinor: 0,
        govFeesMinor: 0,
        carrierFeeMinor: 0,
        landedTotalMinor: offer.landedTotalMinor,
        unitLandedMinor: offer.landedTotalMinor,
        itemPriceDisplay: offer.itemPriceDisplay,
        shippingDisplay: offer.shippingDisplay,
        taxAndDutyDisplay: offer.taxAndDutyDisplay,
        landedTotalDisplay: offer.landedTotalDisplay,
        deltaBadge: offer.deltaBadge,
        taxRegimeApplied: offer.taxRegimeApplied,
        warnings: offer.warnings,
        quarantineReasons: offer.quarantineReasons,
        estimatedDelivery: offer.estimatedDelivery,
        inStock: offer.inStock,
        isSelected: offer.id === selectedId,
        providerId: offer.providerId,
        vendorDomain: offer.vendorDomain,
        breakdownLines: JSON.parse(JSON.stringify(offer.breakdownLines)) as never,
      };
    });
    const selectedWire = wire.find((offer) => offer.id === selectedId) ?? wire[0];
    let offersToStore = stored;
    if (selectedWire) {
      const minted = await this.registry.mintDeeplink(selectedWire.canonicalCheckoutUrl, market, selectedWire.affiliateOutboundUrl);
      const selectedOfferID = `${runID}:${selectedWire.id}`;
      offersToStore = stored.map((offer) =>
        offer.offerID === selectedOfferID ? { ...offer, affiliateOutboundUrl: minted } : offer,
      );
    }
    await this.store.replaceOffers(userID, runID, offersToStore);
    await this.store.setVariationAxes(userID, runID, [
      { axisId: "size", label: "Size", options: ["S", "M", "L"], selectedOption: profile.defaultSizes["top"] ?? "M", sortOrder: 0 },
      { axisId: "colour", label: "Colour", options: ["Black", "White", "Natural"], selectedOption: "Black", sortOrder: 1 },
    ]);
    const selected = selectedWire;
    const landedTotal = selected?.landedTotalMinor ?? 0;
    const breakdown = chosen?.landed ?? null;
    const priceDisplay = formatMinor(landedTotal, MARKET_CURRENCY[market] as CurrencyCode);
    const patch = {
      selectedOfferID: selectedId ? `${runID}:${selectedId}` : null,
      landedTotalMinor: landedTotal,
      currencyCode: MARKET_CURRENCY[market],
      priceDisplay,
      title: sku.title,
      subtitle: selected ? `${selected.vendorName} · landed total` : "Seller to be confirmed",
      landedBreakdown: breakdown,
      estimatedDelivery: selected?.estimatedDelivery ?? null,
    };
    await this.store.appendTimelineEvent(runID, { stepKey: "priced", title: "Landed total ready", detail: priceDisplay, state: "completed" });

    if (landedTotal <= profile.autoBuyUndoMaxMinor) {
      const deadline = this.nowSec() + Math.max(1, profile.undoWindowSeconds || 6);
      await this.store.transitionToUndoWindow(userID, runID, deadline, patch);
      await this.store.appendTimelineEvent(runID, { stepKey: "undo", title: "Undo window", detail: "Cancel within the undo window at no cost.", state: "current" });
      return;
    }
    if (landedTotal <= profile.instantConfirmMaxMinor) {
      await this.store.transitionToAwaitingConfirm(userID, runID, patch, 90);
      await this.store.appendTimelineEvent(runID, { stepKey: "confirm", title: "Awaiting confirmation", detail: "Confirm buy to continue.", state: "current" });
      return;
    }
    await this.store.transitionToNeedsAction(userID, runID, "spending_limit", { ...patch, subtitle: "This total is above your confirm limit." });
    await this.store.appendTimelineEvent(runID, { stepKey: "limit", title: "Spending limit", detail: "Approve this total to continue.", state: "warning" });
  }

  async selectCandidate(userID: string, runID: string, candidateId: string | null): Promise<OrderDetailResponse> {
    const run = await this.store.getRun(userID, runID);
    if (run === null) throw new ApiError(404, "not_found", "That order was not found.");
    if (candidateId === null) {
      await this.cancel(userID, runID);
      return this.detail(userID, runID);
    }
    const candidates = Array.isArray(run.candidates) ? run.candidates as Array<{ id?: string; title?: string; goodsClassification?: string }> : [];
    const chosen = candidates.find((item) => item.id === candidateId);
    if (!chosen) throw new ApiError(404, "not_found", "That item was not found.");
    if (chosen.goodsClassification === "digital_in_app_content") {
      throw new ApiError(422, "digital_goods_not_supported", "PressBuy only buys physical goods and services used outside the app.");
    }
    const profile = await this.store.getOrCreateProfile(userID);
    const capture = run.capture !== null && typeof run.capture === "object" && !Array.isArray(run.capture)
      ? run.capture as Record<string, unknown>
      : {};
    const sourceURL = typeof capture["sourceURL"] === "string" ? capture["sourceURL"] : null;
    const title = chosen.title ?? run.title;
    const suffix = title.includes(" · ") ? title.split(" · ").pop()?.trim() ?? "" : "";
    const gtin14 = /^\d{8,14}$/.test(suffix) ? suffix : run.gtin14;
    const resolved: ResolvedSku = {
      title,
      brand: run.brandName === "PressBuy" ? null : run.brandName,
      gtin14,
      baseMpn: run.baseMpn,
      classification: "physical_or_out_of_app_service",
      productImageURL: run.productImageURL,
      canonicalCheckoutUrl: sourceURL,
      sourcePriceMinor: null,
      candidates: [],
      tier: 3,
    };
    await this.store.setCandidates(userID, runID, []);
    await this.store.clearNeedsAction(userID, runID, "scanning", { title: resolved.title, escalationKind: null });
    await this.priceAndRoute(userID, runID, resolved, profile, resolved.title);
    return this.detail(userID, runID);
  }

  async updateConfiguration(userID: string, runID: string, patch: ConfigurationPatch): Promise<OrderDetailResponse> {
    if (await this.store.isConfigurationLocked(userID, runID)) {
      throw new ApiError(409, "configuration_locked", "This order can no longer be changed.");
    }
    const updated = await this.store.patchConfiguration(userID, runID, patch);
    if (updated === null) throw new ApiError(409, "configuration_locked", "This order can no longer be changed.");
    if (patch.selectedOfferId) {
      const offers = await this.store.listOffers(runID);
      const selected = offers.find((offer) => offer.offerID === patch.selectedOfferId);
      const run = await this.store.getRun(userID, runID);
      if (selected && run) {
        if (selected.partitionBucket === "quarantined") {
          throw new ApiError(409, "offer_quarantined", "That listing is excluded and cannot be selected.");
        }
        const rewritten = offers.map((offer) => {
          const quarantined = offer.partitionBucket === "quarantined";
          const selectedHere = offer.offerID === selected.offerID;
          const delta = selected.landedTotalMinor === 0 ? 0 : offer.landedTotalMinor - selected.landedTotalMinor;
          const currency = (offer.currencyCode ?? run.currencyCode ?? "AUD") as CurrencyCode;
          const deltaBadge = quarantined
            ? "Quarantined"
            : selectedHere
              ? "Selected"
              : delta === 0
                ? formatMinor(0, currency)
                : delta < 0
                  ? `-${formatMinor(-delta, currency)}`
                  : `+${formatMinor(delta, currency)}`;
          return { ...offer, isSelected: selectedHere, deltaBadge };
        });
        await this.store.replaceOffers(userID, runID, rewritten);
        const profile = await this.store.getOrCreateProfile(userID);
        const sellerPatch = {
          selectedOfferID: selected.offerID,
          landedTotalMinor: selected.landedTotalMinor,
          priceDisplay: selected.landedTotalDisplay,
          subtitle: `${selected.vendorName} · landed total`,
          estimatedDelivery: selected.estimatedDelivery,
          currencyCode: selected.currencyCode ?? run.currencyCode,
          landedBreakdown: {
            currency: (selected.currencyCode ?? run.currencyCode ?? "AUD") as CurrencyCode,
            priceSourceUsed: selected.priceSourceUsed as "standard",
            goodsFobMinor: selected.itemFobMinor,
            shippingMinor: selected.shippingMinor ?? 0,
            insuranceMinor: 0,
            customsDutyMinor: selected.customsDutyMinor ?? 0,
            taxMinor: selected.taxGstVatMinor ?? 0,
            taxIncludedInStickerMinor: 0,
            govFeesMinor: selected.govFeesMinor ?? 0,
            carrierFeeMinor: selected.carrierFeeMinor ?? 0,
            landedTotalBeforeCarrierFeeMinor: selected.landedTotalMinor,
            landedTotalEstimatedMinor: selected.landedTotalMinor,
            unitLandedCostMinor: selected.unitLandedMinor,
            packCount: 1,
            taxRegimeApplied: selected.taxRegimeApplied,
            warnings: [...(selected.warnings ?? [])],
            lines: [],
          },
        };
        if (selected.landedTotalMinor > profile.instantConfirmMaxMinor && run.phase !== "needsAction") {
          await this.store.transitionToNeedsAction(userID, runID, "spending_limit", {
            ...sellerPatch,
            subtitle: "This total is above your confirm limit.",
            undoDeadlineEpochSec: null,
          });
        } else if (run.phase === "undoWindow" && selected.landedTotalMinor > profile.autoBuyUndoMaxMinor) {
          await this.store.transitionPhase({
            userID,
            runID,
            fromPhases: ["undoWindow"],
            toPhase: "awaitingConfirm",
            patch: {
              ...sellerPatch,
              undoDeadlineEpochSec: null,
              awaitingConfirmDeadlineEpochSec: this.nowSec() + 90,
            },
          });
        } else {
          await this.store.transitionPhase({
            userID,
            runID,
            fromPhases: [run.phase],
            toPhase: run.phase,
            patch: sellerPatch,
          });
        }
        await this.store.appendTimelineEvent(runID, {
          stepKey: "seller",
          title: "Seller updated",
          detail: `${selected.vendorName} · ${selected.landedTotalDisplay}`,
          state: "completed",
        });
      }
    }
    return this.detail(userID, runID);
  }

  private async completeCheckout(userID: string, runID: string, from: readonly Phase[]): Promise<void> {
    const run = await this.store.getRun(userID, runID);
    if (run === null) return;
    if (!run.dryRun) {
      throw new ApiError(503, "live_checkout_not_connected", "Live checkout is not connected yet. Keep dry-run on until a checkout key is added. Nothing was charged.");
    }
    const moved = await this.store.transitionToOrdering(userID, runID, {});
    if (moved === null && !from.includes(run.phase)) return;
    await this.store.transitionToPurchased(userID, runID, {
      orderConfirmationNumber: `PB-${runID.slice(-6).toUpperCase()}`,
      chainWindowEndsAtEpochSec: this.nowSec() + CHAIN_WINDOW_SEC,
      subtitle: run.dryRun ? "Dry-run purchase complete" : "Purchase complete",
    });
    await this.store.appendTimelineEvent(runID, { stepKey: "purchased", title: "Purchased", detail: run.dryRun ? "Simulated checkout. No merchant was contacted." : "Checkout submitted.", state: "completed" });
  }

  async confirm(userID: string, runID: string): Promise<OrderDetailResponse> {
    await this.expireIfNeeded(userID, runID);
    const run = await this.store.getRun(userID, runID);
    if (run === null) throw new ApiError(404, "not_found", "That order was not found.");
    if (run.phase !== "awaitingConfirm" && run.phase !== "undoWindow") {
      throw new ApiError(409, "not_confirmable", "This order is not waiting for confirmation.");
    }
    await this.completeCheckout(userID, runID, [run.phase]);
    return this.detail(userID, runID);
  }

  async cancel(userID: string, runID: string): Promise<OrderDetailResponse> {
    const run = await this.store.getRun(userID, runID);
    if (run === null) throw new ApiError(404, "not_found", "That order was not found.");
    await this.store.transitionToCancelling(userID, runID);
    await this.store.transitionToCancelled(userID, runID, { subtitle: "Cancelled" });
    await this.store.appendTimelineEvent(runID, { stepKey: "cancelled", title: "Cancelled", detail: "The order was cancelled.", state: "cancelled" });
    return this.detail(userID, runID);
  }

  async approve(userID: string, runID: string): Promise<OrderDetailResponse> {
    const run = await this.store.getRun(userID, runID);
    if (run === null) throw new ApiError(404, "not_found", "That order was not found.");
    if (run.phase !== "needsAction" || (run.escalationKind !== "price_drift" && run.escalationKind !== "spending_limit")) {
      throw new ApiError(409, "not_approvable", "This order is not waiting for approval.");
    }
    await this.store.clearNeedsAction(userID, runID, "awaitingConfirm", { escalationKind: null, subtitle: "Approved" });
    await this.completeCheckout(userID, runID, ["awaitingConfirm"]);
    return this.detail(userID, runID);
  }

  async reconcile(userID: string, runID: string): Promise<OrderDetailResponse> {
    const run = await this.store.getRun(userID, runID);
    if (run === null) throw new ApiError(404, "not_found", "That order was not found.");
    if (run.phase === "needsAction" && run.escalationKind === "three_ds") {
      await this.store.clearNeedsAction(userID, runID, "ordering", { escalationKind: null, sealedSessionURL: null });
      await this.store.transitionToPurchased(userID, runID, {
        orderConfirmationNumber: run.orderConfirmationNumber ?? `PB-${runID.slice(-6).toUpperCase()}`,
        subtitle: "Verified and purchased",
      });
      await this.store.appendTimelineEvent(runID, { stepKey: "verified", title: "Verified", detail: "Bank verification completed.", state: "completed" });
    }
    return this.detail(userID, runID);
  }

  async setLiveWindow(userID: string, runID: string, enabled: boolean): Promise<OrderDetailResponse> {
    const updated = await this.store.setLivePinningEnabled(userID, runID, enabled);
    if (updated === null) throw new ApiError(404, "not_found", "That order was not found.");
    return this.detail(userID, runID);
  }

  async simulate(userID: string, runID: string, event: string): Promise<OrderDetailResponse> {
    const run = await this.store.getRun(userID, runID);
    if (run === null) throw new ApiError(404, "not_found", "That order was not found.");
    if (!run.dryRun) throw new ApiError(409, "not_dry_run", "Simulation is only available for dry-run orders.");
    if (run.phase === "delivered" || run.phase === "cancelled" || run.phase === "failed") {
      return this.detail(userID, runID);
    }
    if (event === "three_ds") {
      await this.ensurePurchasable(userID, runID);
      const current = await this.store.getRun(userID, runID);
      if (current && (current.phase === "purchased" || current.phase === "ordering" || current.phase === "awaitingConfirm")) {
        if (current.phase !== "ordering" && current.phase !== "purchased") await this.ensurePurchased(userID, runID);
        const ready = await this.store.getRun(userID, runID);
        if (ready?.phase === "purchased") {
          await this.store.transitionPhase({ userID, runID, fromPhases: ["purchased"], toPhase: "ordering" });
        }
        await this.store.transitionToNeedsAction(userID, runID, "three_ds" as EscalationKind, {
          subtitle: "3DS verification required",
          sealedSessionURL: "https://bank.example/3ds",
        });
      }
    } else if (event === "price_drift") {
      await this.ensurePurchasable(userID, runID);
      const current = await this.store.getRun(userID, runID);
      if (current?.phase === "purchased") {
        await this.store.transitionPhase({ userID, runID, fromPhases: ["purchased"], toPhase: "ordering" });
      }
      const next = (run.landedTotalMinor ?? 0) + 800;
      await this.store.transitionToNeedsAction(userID, runID, "price_drift", {
        subtitle: "Price changed at checkout · Approve",
        landedTotalMinor: next,
        priceDisplay: formatMinor(next, (run.currencyCode ?? "AUD") as CurrencyCode),
        crossmintTotalMinor: next,
      });
    } else if (event === "shipped") {
      const current = await this.store.getRun(userID, runID);
      if (current?.phase === "purchased") {
        await this.store.transitionToShipped(userID, runID, { carrierName: "Australia Post", trackingNumber: "PBTRACK123", subtitle: "Shipped" });
        await this.store.appendTimelineEvent(runID, { stepKey: "shipped", title: "Shipped", detail: "Australia Post · PBTRACK123", state: "completed" });
      }
    } else if (event === "delivered") {
      const current = await this.store.getRun(userID, runID);
      if (current?.phase === "purchased") {
        await this.store.transitionToShipped(userID, runID, { carrierName: "Australia Post", trackingNumber: "PBTRACK123" });
        await this.store.appendTimelineEvent(runID, { stepKey: "shipped", title: "Shipped", detail: "Australia Post · PBTRACK123", state: "completed" });
      }
      const shipped = await this.store.getRun(userID, runID);
      if (shipped?.phase === "shipped" || shipped?.phase === "purchased") {
        await this.store.transitionToDelivered(userID, runID, { subtitle: "Delivered" });
        await this.store.appendTimelineEvent(runID, { stepKey: "delivered", title: "Delivered", detail: "The parcel was delivered.", state: "completed" });
      }
    } else if (event === "rotate") {
      if (run.phase !== "purchased" && run.phase !== "shipped") await this.ensurePurchased(userID, runID);
      const current = await this.store.getRun(userID, runID);
      if (current) {
        await this.store.advanceRotation({
          userID,
          runID,
          expectedGeneration: current.chainGeneration,
          nextCycleStartedAtEpochSec: this.nowSec(),
          nextChainWindowEndsAtEpochSec: this.nowSec() + CHAIN_WINDOW_SEC,
        });
      }
    } else {
      throw new ApiError(400, "unknown_event", "That simulation event is not supported.");
    }
    return this.detail(userID, runID);
  }

  private async ensurePurchasable(userID: string, runID: string): Promise<void> {
    const run = await this.store.getRun(userID, runID);
    if (run && (run.phase === "awaitingConfirm" || run.phase === "undoWindow")) {
      await this.completeCheckout(userID, runID, [run.phase]);
    }
  }

  private async ensurePurchased(userID: string, runID: string): Promise<void> {
    await this.ensurePurchasable(userID, runID);
    const run = await this.store.getRun(userID, runID);
    if (run && run.phase !== "purchased" && run.phase !== "shipped" && run.phase !== "delivered") {
      await this.store.transitionToPurchased(userID, runID, { orderConfirmationNumber: `PB-${runID.slice(-6).toUpperCase()}` });
    }
  }

  async resumePricing(userID: string, runID: string): Promise<OrderDetailResponse> {
    const run = await this.store.getRun(userID, runID);
    if (run === null) throw new ApiError(404, "not_found", "That order was not found.");
    if (run.phase !== "scanning") {
      throw new ApiError(409, "not_scanning", "Pricing can be finished only while an order is still scanning.");
    }
    const profile = await this.store.getOrCreateProfile(userID);
    await this.priceAndRoute(userID, runID, {
      title: run.title,
      brand: run.brandName === "PressBuy" ? null : run.brandName,
      gtin14: run.gtin14,
      baseMpn: run.baseMpn,
      classification: "physical_or_out_of_app_service",
      productImageURL: run.productImageURL,
      canonicalCheckoutUrl: null,
      sourcePriceMinor: null,
      candidates: [],
      tier: 1,
    }, profile);
    return this.detail(userID, runID);
  }

  async bakeoffSummary(stage: BakeoffStage): Promise<BakeoffSummaryResponse> {
    const recorded = await this.store.getBakeoffSummary(stage);
    const meta = this.registry.metaFor(stage);
    const byId = new Map(recorded.providers.map((provider) => [provider.providerId, provider]));
    const providers = meta.map((item) => {
      const existing = byId.get(item.id);
      return {
        providerId: item.id,
        displayName: item.displayName,
        stage,
        live: item.live,
        missingEnv: [...item.missingEnv],
        runs: existing?.runs ?? 0,
        matchRatePpm: existing?.matchRatePpm ?? null,
        medianLatencyMs: existing?.medianLatencyMs ?? null,
        costPer1kMicroUsd: existing?.costPer1kMicroUsd ?? null,
        failureRatePpm: existing?.failureRatePpm ?? null,
        priceAccuracyRatePpm: existing?.priceAccuracyRatePpm ?? null,
        listPricePer1kDisplay: item.listPricePer1kDisplay,
      };
    });
    const leader = providers.reduce<(typeof providers)[number] | null>((best, item) => {
      if (item.runs === 0) return best;
      if (best === null) return item;
      const itemMatch = item.matchRatePpm ?? -1;
      const bestMatch = best.matchRatePpm ?? -1;
      if (itemMatch > bestMatch) return item;
      if (itemMatch === bestMatch && item.runs > best.runs) return item;
      return best;
    }, null);
    return {
      stage,
      captureCount: recorded.captureCount,
      leader,
      providers,
      lastCapture: recorded.lastCapture,
      liveCount: providers.filter((item) => item.live).length,
      offlineCount: providers.filter((item) => !item.live).length,
    };
  }

  async replay(limit: number): Promise<{ replayedCaptures: number; providerRunsRecorded: number }> {
    const runs = await this.store.listRunsForReplay(Math.max(1, Math.min(limit, 50)));
    let recorded = 0;
    for (const run of runs) {
      const profile = await this.store.getOrCreateProfile(run.userID);
      const resolved: ResolvedSku = {
        title: run.title,
        brand: run.brandName,
        gtin14: run.gtin14,
        baseMpn: run.baseMpn,
        classification: "physical_or_out_of_app_service",
        productImageURL: run.productImageURL,
        canonicalCheckoutUrl: null,
        sourcePriceMinor: null,
        candidates: [],
        tier: 2,
      };
      const before = recorded;
      await this.recordBakeoff(run.userID, run.runID, resolved, profile, undefined, run.title);
      recorded = before + this.registry.catalogMeta().length;
    }
    return { replayedCaptures: runs.length, providerRunsRecorded: recorded };
  }
}

export function landedFromUnknown(value: LandedCostBreakdown | null): LandedCostBreakdown | null {
  return value;
}

void computeLandedCost;
