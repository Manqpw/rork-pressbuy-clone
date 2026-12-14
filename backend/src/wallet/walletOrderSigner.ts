import forge from "node-forge";
import JSZip from "jszip";
import { timingSafeEqual } from "node:crypto";
import { WALLET_ORDER_TYPE_ID, type LandedCostBreakdown } from "../types/contracts.js";
import type { EnvBag } from "../types/ports.js";

const sha256Hex = async (bytes: Uint8Array): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
};

// --- tiny PNG encoder (RGBA, filter 0, CompressionStream deflate) ---
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    const b = data[i] ?? 0;
    c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crcInput = new Uint8Array(4 + data.length);
  for (let i = 0; i < 4; i++) crcInput[i] = type.charCodeAt(i);
  crcInput.set(data, 4);
  view.setUint32(8 + data.length, crc32(crcInput));
  return out;
}
async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream("deflate");
  const writer = stream.writable.getWriter();
  void writer.write(data as BufferSource);
  void writer.close();
  const buf = await new Response(stream.readable).arrayBuffer();
  return new Uint8Array(buf);
}
export async function encodePng(width: number, height: number, rgba: (x: number, y: number) => readonly [number, number, number, number]): Promise<Uint8Array> {
  const raw = new Uint8Array(height * (1 + width * 4));
  let offset = 0;
  for (let y = 0; y < height; y++) {
    raw[offset++] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = rgba(x, y);
      raw[offset++] = r & 0xff;
      raw[offset++] = g & 0xff;
      raw[offset++] = b & 0xff;
      raw[offset++] = a & 0xff;
    }
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = await deflate(raw);
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [signature, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function iconPixel(size: number, border: number): (x: number, y: number) => readonly [number, number, number, number] {
  return (x, y) => {
    const nearEdge = x < border || y < border || x >= size - border || y >= size - border;
    if (nearEdge) return [27, 24, 21, 255] as const;
    //-bag-like mark: solid vermilion square centre
    const cx = size / 2;
    const cy = size / 2;
    const half = size * 0.22;
    if (Math.abs(x - cx) < half && Math.abs(y - cy) < half) return [214, 69, 43, 255] as const;
    return [245, 240, 232, 255] as const;
  };
}

export interface WalletLineItemInput {
  readonly name: string;
  readonly quantity?: number;
  readonly priceMinor?: number;
  readonly unitPriceMinor?: number;
  readonly currency?: string;
  readonly productIdentifier?: string;
}

export interface WalletOrderInput {
  readonly runID: string;
  readonly webServiceURL: string;
  readonly authenticationToken: string;
  readonly status?: string;
  readonly merchantName?: string;
  readonly merchant?: { readonly name: string; readonly logoText?: string } | string;
  readonly title?: string;
  readonly lineItems?: readonly WalletLineItemInput[];
  readonly currencyCode?: string;
  readonly landedBreakdown?: LandedCostBreakdown | null;
  readonly landedTotalMinor?: number;
  readonly paymentSummary?: string;
  readonly carrierName?: string | null;
  readonly trackingNumber?: string | null;
  readonly estimatedDelivery?: string | null;
  readonly shippingSummary?: string;
  readonly orderConfirmationNumber?: string | null;
  readonly createdAtEpochSec?: number;
  readonly updatedAtEpochSec?: number;
  readonly itemJpeg?: Uint8Array | null;
}

export class WalletSigningNotConfiguredError extends Error {
  readonly code = "signing_not_configured" as const;
  constructor() {
    super("wallet signing_not_configured: WALLET_ORDER_CERT_PEM, WALLET_ORDER_KEY_PEM and WALLET_WWDR_CERT_PEM are required");
    this.name = "WalletSigningNotConfiguredError";
  }
}

export type WalletArchiveResult =
  | { readonly kind: "signed"; readonly archive: Uint8Array }
  | { readonly kind: "signing_not_configured" };

export interface WalletOrderSigner {
  readonly isConfigured: boolean;
  buildSignedArchive(order: WalletOrderInput): Promise<Uint8Array>;
  tryBuildSignedArchive(order: WalletOrderInput): Promise<WalletArchiveResult>;
}

/** Per-order >= 16-byte random hex authentication token (32 random bytes -> 64 hex chars). */
export function generateWalletAuthenticationToken(randomBytes?: (length: number) => Uint8Array): string {
  const bytes = randomBytes !== undefined ? randomBytes(32) : crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function formatMinorDecimal(minor: number): string {
  const value = BigInt(Math.trunc(minor));
  const negative = value < 0n;
  const abs = negative ? -value : value;
  return `${negative ? "-" : ""}${(abs / 100n).toString()}.${(abs % 100n).toString().padStart(2, "0")}`;
}

export class InMemoryWalletOrderSigner implements WalletOrderSigner {
  readonly isConfigured: boolean;
  private readonly certPem: string | null;
  private readonly keyPem: string | null;
  private readonly wwdrPem: string | null;

  constructor(params?: { certPem?: string | null; keyPem?: string | null; wwdrPem?: string | null }) {
    this.certPem = params?.certPem ?? null;
    this.keyPem = params?.keyPem ?? null;
    this.wwdrPem = params?.wwdrPem ?? null;
    this.isConfigured = Boolean(this.certPem && this.keyPem && this.wwdrPem);
  }

  async tryBuildSignedArchive(order: WalletOrderInput): Promise<WalletArchiveResult> {
    if (!this.isConfigured) return { kind: "signing_not_configured" };
    return { kind: "signed", archive: await this.buildSignedArchive(order) };
  }

  async buildSignedArchive(order: WalletOrderInput): Promise<Uint8Array> {
    if (!this.isConfigured || !this.certPem || !this.keyPem || !this.wwdrPem) {
      throw new WalletSigningNotConfiguredError();
    }
    if (!/^[0-9a-fA-F]{32,}$/.test(order.authenticationToken)) {
      throw new Error("wallet_authentication_token_too_short: authenticationToken must be at least 16 bytes of hex");
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const merchantName =
      typeof order.merchant === "string" ? order.merchant : (order.merchant?.name ?? order.merchantName ?? "PressBuy");
    const breakdown = order.landedBreakdown ?? null;
    const currency = order.currencyCode ?? breakdown?.currency ?? "AUD";
    const lineItems = (order.lineItems ?? []).map((li) => ({
      name: li.name,
      quantity: li.quantity ?? 1,
      ...(li.priceMinor !== undefined ? { price: formatMinorDecimal(li.priceMinor), priceMinor: li.priceMinor } : {}),
      ...(li.unitPriceMinor !== undefined ? { unitPriceMinor: li.unitPriceMinor } : {}),
      ...(li.currency !== undefined ? { currency: li.currency } : {}),
      ...(li.productIdentifier !== undefined ? { productIdentifier: li.productIdentifier } : {}),
    }));
    if (lineItems.length === 0 && order.title) {
      lineItems.push({ name: order.title, quantity: 1 });
    }
    const paymentLines = breakdown
      ? breakdown.lines.map((l) => ({ key: l.key, label: l.label, amountMinor: l.amountMinor, display: l.display, includedInSticker: l.includedInSticker }))
      : [];
    const orderJson: Record<string, unknown> = {
      schemaVersion: 1,
      orderTypeIdentifier: WALLET_ORDER_TYPE_ID,
      orderIdentifier: order.runID,
      orderManagementURL: `pressbuy://runs/${order.runID}/detail`,
      webServiceURL: order.webServiceURL,
      authenticationToken: order.authenticationToken,
      status: order.status ?? "purchased",
      merchant: {
        name: merchantName,
        logoText: typeof order.merchant === "object" && order.merchant !== null ? (order.merchant.logoText ?? merchantName) : merchantName,
      },
      ...(order.title !== undefined ? { title: order.title } : {}),
      lineItems,
      payment: {
        summary: order.paymentSummary ?? null,
        currency,
        ...(breakdown !== null
          ? {
              landedTotalMinor: breakdown.landedTotalEstimatedMinor,
              landedTotalBeforeCarrierFeeMinor: breakdown.landedTotalBeforeCarrierFeeMinor,
              goodsFobMinor: breakdown.goodsFobMinor,
              shippingMinor: breakdown.shippingMinor,
              insuranceMinor: breakdown.insuranceMinor,
              customsDutyMinor: breakdown.customsDutyMinor,
              taxMinor: breakdown.taxMinor,
              taxIncludedInStickerMinor: breakdown.taxIncludedInStickerMinor,
              govFeesMinor: breakdown.govFeesMinor,
              carrierFeeMinor: breakdown.carrierFeeMinor,
              taxRegimeApplied: breakdown.taxRegimeApplied,
              priceSourceUsed: breakdown.priceSourceUsed,
              lines: paymentLines,
            }
          : order.landedTotalMinor !== undefined
            ? { landedTotalMinor: order.landedTotalMinor, lines: paymentLines }
            : { lines: paymentLines }),
      },
      fulfillment: {
        shipping: {
          summary: order.shippingSummary ?? null,
          carrier: order.carrierName ?? null,
          trackingNumber: order.trackingNumber ?? null,
          estimatedDelivery: order.estimatedDelivery ?? null,
        },
      },
      shipping: {
        carrier: order.carrierName ?? null,
        trackingNumber: order.trackingNumber ?? null,
        estimatedDelivery: order.estimatedDelivery ?? null,
      },
      ...(order.orderConfirmationNumber ? { orderConfirmationNumber: order.orderConfirmationNumber } : {}),
      createdAt: order.createdAtEpochSec ?? nowSec,
      updatedAt: order.updatedAtEpochSec ?? nowSec,
      createdAtEpochSec: order.createdAtEpochSec ?? nowSec,
      updatedAtEpochSec: order.updatedAtEpochSec ?? nowSec,
    };

    const encoder = new TextEncoder();
    const orderBytes = encoder.encode(JSON.stringify(orderJson, null, 2));
    const icon29 = await encodePng(29, 29, iconPixel(29, 3));
    const icon58 = await encodePng(58, 58, iconPixel(58, 6));

    const files: { name: string; bytes: Uint8Array }[] = [
      { name: "order.json", bytes: orderBytes },
      { name: "icon.png", bytes: icon29 },
      { name: "icon@2x.png", bytes: icon58 },
    ];
    if (order.itemJpeg && order.itemJpeg.length > 0) files.push({ name: "item@2x.jpg", bytes: order.itemJpeg });

    const manifest: Record<string, string> = {};
    for (const f of files) manifest[f.name] = await sha256Hex(f.bytes);
    const manifestBytes = encoder.encode(JSON.stringify(manifest, null, 2));

    const signatureDer = this.signManifest(manifestBytes);

    const zip = new JSZip();
    for (const f of files) zip.file(f.name, f.bytes);
    zip.file("manifest.json", manifestBytes);
    zip.file("signature", signatureDer);
    const archive = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
    return new Uint8Array(archive);
  }

  private signManifest(manifestBytes: Uint8Array): Uint8Array {
    const certPem = this.certPem as string;
    const keyPem = this.keyPem as string;
    const wwdrPem = this.wwdrPem as string;
    const signerCert = forge.pki.certificateFromPem(certPem);
    const wwdrCert = forge.pki.certificateFromPem(wwdrPem);
    const signerKey = forge.pki.privateKeyFromPem(keyPem);
    const p7 = forge.pkcs7.createSignedData();
    p7.content = forge.util.createBuffer(bytesToBinaryString(manifestBytes));
    p7.addCertificate(signerCert);
    p7.addCertificate(wwdrCert);
    const oid = (value: string | undefined, name: string): string => {
      if (value === undefined) throw new Error(`node-forge missing OID: ${name}`);
      return value;
    };
    p7.addSigner({
      key: signerKey,
      certificate: signerCert,
      digestAlgorithm: oid(forge.pki.oids.sha256, "sha256"),
      authenticatedAttributes: [
        { type: oid(forge.pki.oids.contentType, "contentType"), value: oid(forge.pki.oids.data, "data") },
        // forge fills the signing-time value from the current time while signing.
        { type: oid(forge.pki.oids.signingTime, "signingTime") },
        { type: oid(forge.pki.oids.messageDigest, "messageDigest") },
      ],
    });
    p7.sign({ detached: true });
    const der = forge.asn1.toDer(p7.toAsn1()).getBytes();
    const out = new Uint8Array(der.length);
    for (let i = 0; i < der.length; i++) out[i] = der.charCodeAt(i) & 0xff;
    return out;
  }
}

function bytesToBinaryString(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return s;
}

export function createWalletSignerFromEnv(env: EnvBag): InMemoryWalletOrderSigner {
  return new InMemoryWalletOrderSigner({
    certPem: env["WALLET_ORDER_CERT_PEM"] ?? null,
    keyPem: env["WALLET_ORDER_KEY_PEM"] ?? null,
    wwdrPem: env["WALLET_WWDR_CERT_PEM"] ?? null,
  });
}

export const createWalletOrderSignerFromEnv = createWalletSignerFromEnv;

export function verifyAppleOrderAuthorization(header: string | null | undefined, expectedToken: string): boolean {
  if (!header || !expectedToken) return false;
  const prefix = "AppleOrder ";
  if (!header.startsWith(prefix)) return false;
  const presented = header.slice(prefix.length).trim();
  if (presented.length === 0) return false;
  const a = new TextEncoder().encode(presented);
  const b = new TextEncoder().encode(expectedToken);
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
