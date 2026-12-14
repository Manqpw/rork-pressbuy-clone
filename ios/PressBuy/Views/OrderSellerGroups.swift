import SwiftUI

/// Product variation axes. Chips call `updateConfiguration` pre-checkout;
/// after checkout starts the order is locked and the axes are shown read-only.
struct OrderVariationsView: View {
    let detail: OrderDetailResponse
    var isBusy: Bool
    var onSelect: (ProductVariationAxis, String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                PB.sectionLabel("Configuration")
                Spacer()
                if !detail.canModifyOrSwitchVendor {
                    Label("Locked", systemImage: "lock.fill")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(PB.secondary)
                }
            }
            if detail.variations.isEmpty {
                Text("No variations for this item.")
                    .font(.subheadline)
                    .foregroundStyle(PB.secondary)
            } else {
                ForEach(detail.variations) { axis in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(axis.label)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(PB.ink)
                        FlexChips(options: axis.options, selected: axis.selectedOption) { option in
                            onSelect(axis, option)
                        }
                        .disabled(!detail.canModifyOrSwitchVendor || isBusy)
                    }
                }
            }
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Small flowing chip row built from layout bounds, so it adapts to any width.
private struct FlexChips: View {
    let options: [String]
    let selected: String?
    var onSelect: (String) -> Void

    var body: some View {
        // Two-column adaptive grid keeps chips tappable at large Dynamic Type.
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: 8)], alignment: .leading, spacing: 8) {
            ForEach(options, id: \.self) { option in
                let isSelected = option == selected
                Button(option) { onSelect(option) }
                    .font(.subheadline.weight(isSelected ? .bold : .regular))
                    .foregroundStyle(isSelected ? .white : PB.ink)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity)
                    .background(isSelected ? PB.ink : PB.canvas, in: Capsule())
                    .overlay(Capsule().stroke(PB.hairline, lineWidth: 1))
                    .pbPressFeedback()
            }
        }
    }
}

/// The four partitioned seller groups. The selected seller is vermilion;
/// quarantined listings sit in a collapsed disclosure with their reasons.
struct OrderSellerGroupsView: View {
    let detail: OrderDetailResponse
    var isBusy: Bool
    var onSelectSeller: (VendorPriceOffer) -> Void

    @State private var quarantineExpanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            PB.sectionLabel("Sellers compared")
            group(bucket: .domesticAuthorized, title: "Authorised domestic stockists", note: nil)
            group(bucket: .domestic3P, title: "Domestic marketplace sellers", note: "Local seller — warranty and returns are handled by the marketplace seller.")
            group(bucket: .crossBorder, title: "Cross-border imports", note: "Import duty and tax are itemised in the landed total. Cross-border goods may not carry a domestic manufacturer warranty.")
            quarantineGroup
        }
    }

    @ViewBuilder
    private func group(bucket: OfferBucket, title: String, note: String?) -> some View {
        let offers = detail.offers(in: bucket)
        VStack(alignment: .leading, spacing: 10) {
            Text(title)
                .font(.headline)
                .foregroundStyle(PB.ink)
            if let note {
                Text(note)
                    .font(.footnote)
                    .foregroundStyle(PB.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if offers.isEmpty {
                Text("No sellers in this group.")
                    .font(.subheadline)
                    .foregroundStyle(PB.secondary)
            } else {
                ForEach(offers) { offer in
                    SellerRow(offer: offer, detail: detail, isBusy: isBusy, onSelectSeller: onSelectSeller)
                }
            }
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var quarantineGroup: some View {
        let offers = detail.offers(in: .quarantined)
        VStack(alignment: .leading, spacing: 10) {
            Button {
                withAnimation(.easeInOut(duration: 0.2)) { quarantineExpanded.toggle() }
            } label: {
                HStack(spacing: 8) {
                    Text("Quarantined listings")
                        .font(.headline)
                        .foregroundStyle(PB.ink)
                    Text("\(offers.count)")
                        .font(.caption.weight(.bold).monospacedDigit())
                        .foregroundStyle(PB.secondary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(PB.canvas, in: Capsule())
                    Spacer()
                    Image(systemName: quarantineExpanded ? "chevron.up" : "chevron.down")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(PB.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .pbPressFeedback()

            if quarantineExpanded {
                if offers.isEmpty {
                    Text("Nothing was excluded.")
                        .font(.subheadline)
                        .foregroundStyle(PB.secondary)
                } else {
                    ForEach(offers) { offer in
                        SellerRow(offer: offer, detail: detail, isBusy: isBusy, onSelectSeller: onSelectSeller)
                    }
                }
            }
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct SellerRow: View {
    let offer: VendorPriceOffer
    let detail: OrderDetailResponse
    var isBusy: Bool
    var onSelectSeller: (VendorPriceOffer) -> Void

    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(offer.vendorName)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(PB.ink)
                            .lineLimit(2)
                        if offer.isSelected {
                            Image(systemName: "checkmark.circle.fill")
                                .foregroundStyle(PB.vermilion)
                                .font(.subheadline)
                        }
                    }
                    Text(pbSellerTier(offer.sellerTier))
                        .font(.caption)
                        .foregroundStyle(PB.secondary)
                    if !offer.estimatedDelivery.isEmpty {
                        Text("Delivery: \(offer.estimatedDelivery)")
                            .font(.caption)
                            .foregroundStyle(PB.secondary)
                    }
                }
                Spacer(minLength: 8)
                VStack(alignment: .trailing, spacing: 4) {
                    Text(offer.landedTotalDisplay)
                        .font(.subheadline.weight(.bold).monospacedDigit())
                        .foregroundStyle(offer.isSelected ? PB.vermilion : PB.ink)
                    if !offer.deltaBadge.isEmpty {
                        Text(offer.deltaBadge)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(deltaIsSaving ? PB.saving : PB.secondary)
                    }
                }
            }

            breakdownText
                .font(.caption)
                .foregroundStyle(PB.secondary)
                .fixedSize(horizontal: false, vertical: true)

            if !offer.quarantineReasons.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(offer.quarantineReasons, id: \.self) { reason in
                        Label(pbQuarantineReason(reason), systemImage: "exclamationmark.shield")
                            .font(.caption)
                            .foregroundStyle(PB.caution)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }

            if !offer.warnings.isEmpty {
                ForEach(offer.warnings, id: \.self) { warning in
                    Text(pbWarningText(warning))
                        .font(.caption)
                        .foregroundStyle(PB.caution)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            HStack(spacing: 10) {
                if offer.isSelected {
                    Text("Selected seller")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(PB.vermilion)
                } else if detail.canModifyOrSwitchVendor, offer.bucket != .quarantined {
                    Button("Select") { onSelectSeller(offer) }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(PB.ink)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .background(PB.canvas, in: Capsule())
                        .overlay(Capsule().stroke(PB.hairline, lineWidth: 1))
                        .disabled(isBusy)
                        .pbPressFeedback()
                }
                if !offer.inStock {
                    Text("Out of stock")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(PB.secondary)
                }
                Spacer()
                if let storeURL = storeURL {
                    Button("Open in Store App") { openURL(storeURL) }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(PB.ink)
                        .pbPressFeedback()
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(PB.canvas.opacity(0.55), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(offer.isSelected ? PB.vermilion : PB.hairline.opacity(0.7), lineWidth: offer.isSelected ? 2 : 1)
        )
    }

    private var breakdownText: Text {
        Text("\(offer.itemPriceDisplay) · Shipping \(offer.shippingDisplay) · Tax & duty \(offer.taxAndDutyDisplay)")
    }

    private var deltaIsSaving: Bool {
        offer.deltaBadge.contains("-") || offer.deltaBadge.lowercased().contains("save") || offer.deltaBadge.lowercased().contains("cheaper")
    }

    private var storeURL: URL? {
        let candidate = offer.affiliateOutboundUrl ?? offer.canonicalCheckoutUrl
        guard !candidate.isEmpty else { return nil }
        return SealedURLValidator.validateApprovalURL(candidate)
    }
}

/// Multi-step status timeline.
struct OrderTimelineView: View {
    let events: [OrderTimelineEvent]

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            PB.sectionLabel("Timeline")
            if events.isEmpty {
                Text("No timeline events yet.")
                    .font(.subheadline)
                    .foregroundStyle(PB.secondary)
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(events.enumerated()), id: \.element.id) { index, event in
                        HStack(alignment: .top, spacing: 12) {
                            VStack(spacing: 0) {
                                Image(systemName: icon(for: event.state))
                                    .font(.system(size: 13, weight: .semibold))
                                    .foregroundStyle(color(for: event.state))
                                    .frame(width: 22, height: 22)
                                if index < events.count - 1 {
                                    Rectangle()
                                        .fill(PB.hairline)
                                        .frame(width: 1.5)
                                        .frame(maxHeight: .infinity)
                                }
                            }
                            VStack(alignment: .leading, spacing: 2) {
                                Text(event.title)
                                    .font(.subheadline.weight(event.state == .current ? .bold : .semibold))
                                    .foregroundStyle(PB.ink)
                                if !event.detail.isEmpty {
                                    Text(event.detail)
                                        .font(.footnote)
                                        .foregroundStyle(PB.secondary)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                                if let stamp = formattedTimestamp(event.timestampISO8601) {
                                    Text(stamp)
                                        .font(.caption.monospacedDigit())
                                        .foregroundStyle(PB.secondary)
                                }
                            }
                            .padding(.bottom, index < events.count - 1 ? 14 : 0)
                            Spacer(minLength: 0)
                        }
                    }
                }
            }
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func icon(for state: OrderTimelineEvent.State) -> String {
        switch state {
        case .completed: return "checkmark.circle.fill"
        case .current: return "circle.fill"
        case .upcoming: return "circle"
        case .warning: return "exclamationmark.triangle.fill"
        case .cancelled: return "xmark.circle.fill"
        }
    }

    private func color(for state: OrderTimelineEvent.State) -> Color {
        switch state {
        case .completed: return PB.saving
        case .current: return PB.ink
        case .upcoming: return PB.secondary
        case .warning: return PB.caution
        case .cancelled: return PB.secondary
        }
    }

    private func formattedTimestamp(_ raw: String?) -> String? {
        guard let raw, !raw.isEmpty else { return nil }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let date = formatter.date(from: raw) ?? {
            let plain = ISO8601DateFormatter()
            plain.formatOptions = [.withInternetDateTime]
            return plain.date(from: raw)
        }()
        guard let date else { return raw }
        return date.formatted(date: .abbreviated, time: .shortened)
    }
}
