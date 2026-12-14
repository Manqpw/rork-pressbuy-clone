import SwiftUI

/// Bake-Off tab: every provider option for the picked stage, scored side by
/// side. The leader is marked in vermilion; stand-ins are labelled as such.
struct BakeoffView: View {
    @State private var stage: BakeoffStage = .vision
    @State private var summary: BakeoffSummaryResponse?
    @State private var isLoading = true
    @State private var errorMessage: String?
    @State private var isReplaying = false
    @State private var replayTrigger = 0
    @State private var replayStatus: String?

    var body: some View {
        NavigationStack {
            ZStack {
                PB.canvas.ignoresSafeArea()
                content
            }
            .navigationTitle("Bake-Off")
            .navigationBarTitleDisplayMode(.large)
            .task(id: stage) { await load() }
            .refreshable { await load() }
            .pbErrorAlert($errorMessage)
            .sensoryFeedback(.success, trigger: replayTrigger)
        }
    }

    @ViewBuilder
    private var content: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                stagePicker

                if isLoading && summary == nil {
                    VStack(spacing: 12) {
                        ProgressView()
                        Text("Loading the \(stage.title) bake-off…")
                            .font(.subheadline)
                            .foregroundStyle(PB.secondary)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 32)
                } else if let summary {
                    header(summary)
                    if let last = summary.lastCapture {
                        lastCaptureCard(last)
                    }
                    leaderboard(summary)
                    replayCard
                } else {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("No bake-off data yet")
                            .font(.title3.weight(.bold))
                            .foregroundStyle(PB.ink)
                        Text(errorMessage ?? "Pull to refresh and try again.")
                            .font(.body)
                            .foregroundStyle(PB.secondary)
                        Button("Try again") { Task { await load() } }
                            .buttonStyle(PBOutlineButtonStyle())
                            .frame(maxWidth: 220)
                    }
                    .pbCard()
                    .padding(18)
                }
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var stagePicker: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(BakeoffStage.allCases, id: \.self) { option in
                    let isSelected = option == stage
                    Button(option.title) { stage = option }
                        .font(.subheadline.weight(isSelected ? .bold : .semibold))
                        .foregroundStyle(isSelected ? .white : PB.ink)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 9)
                        .background(isSelected ? PB.ink : PB.surface, in: Capsule())
                        .overlay(Capsule().stroke(isSelected ? PB.ink : PB.hairline, lineWidth: 1))
                        .pbPressFeedback()
                }
            }
            .padding(.vertical, 2)
        }
    }

    private func header(_ summary: BakeoffSummaryResponse) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            PB.sectionLabel("\(summary.stage.title) · \(summary.captureCount) captures scored")
            HStack(spacing: 8) {
                statChip("\(summary.liveCount) live")
                statChip("\(summary.offlineCount) offline stand-ins")
                if let leader = summary.leader {
                    Text("Leader: \(leader.displayName)")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(PB.vermilion)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(PB.vermilion.opacity(0.12), in: Capsule())
                }
            }
        }
    }

    private func statChip(_ text: String) -> some View {
        Text(text)
            .font(.caption.weight(.semibold))
            .foregroundStyle(PB.secondary)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(PB.surface, in: Capsule())
            .overlay(Capsule().stroke(PB.hairline, lineWidth: 1))
    }

    private func lastCaptureCard(_ last: BakeoffLastCapture) -> some View {
        HStack(spacing: 12) {
            PBThumbnail(filename: last.thumbnailFilename, productImageURL: last.productImageURL, size: 56)
            VStack(alignment: .leading, spacing: 3) {
                PB.sectionLabel("Last capture")
                Text(last.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(PB.ink)
                    .lineLimit(2)
                Text("\(last.agreed) of \(last.total) providers agreed · \(last.priceWithinToleranceCount) within price tolerance")
                    .font(.caption)
                    .foregroundStyle(PB.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .pbCard()
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func leaderboard(_ summary: BakeoffSummaryResponse) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            PB.sectionLabel("Leaderboard")
            if summary.providers.isEmpty {
                Text("No providers have scored runs at this stage yet. Replay captures to record the first runs.")
                    .font(.subheadline)
                    .foregroundStyle(PB.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pbCard()
                    .padding(18)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                ForEach(summary.providers) { provider in
                    providerRow(provider, isLeader: summary.leader?.providerId == provider.providerId)
                }
            }
        }
    }

    private func providerRow(_ provider: BakeoffProviderStat, isLeader: Bool) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(provider.displayName)
                            .font(.headline)
                            .foregroundStyle(isLeader ? PB.vermilion : PB.ink)
                            .lineLimit(2)
                        if isLeader {
                            Text("LEADER")
                                .font(.system(size: 10, weight: .bold))
                                .tracking(0.6)
                                .foregroundStyle(.white)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(PB.vermilion, in: Capsule())
                        }
                    }
                    Text("\(provider.runs) runs")
                        .font(.caption)
                        .foregroundStyle(PB.secondary)
                }
                Spacer(minLength: 8)
                liveLabel(provider.live)
            }

            LazyVGrid(columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)], alignment: .leading, spacing: 10) {
                stat("Agreement", PBFormat.ppmPercentOneDecimal(provider.matchRatePpm))
                stat("Speed (median)", PBFormat.latency(provider.medianLatencyMs))
                stat("Cost per 1,000 lookups", PBFormat.costPer1k(provider.costPer1kMicroUsd))
                stat("Failure rate", PBFormat.ppmPercentOneDecimal(provider.failureRatePpm))
                stat("Landed-price error", landedPriceError(provider))
                stat("List price", provider.listPricePer1kDisplay.isEmpty ? "—" : provider.listPricePer1kDisplay)
            }

            if !provider.missingEnv.isEmpty {
                Text("Needs: \(provider.missingEnv.joined(separator: ", "))")
                    .font(.caption)
                    .foregroundStyle(PB.caution)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .pbCard()
        .overlay(
            RoundedRectangle(cornerRadius: PB.cardCorner, style: .continuous)
                .stroke(isLeader ? PB.vermilion : PB.hairline.opacity(0.0), lineWidth: isLeader ? 2 : 0)
        )
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func liveLabel(_ live: Bool) -> some View {
        Text(live ? "LIVE" : "OFFLINE STAND-IN")
            .font(.system(size: 10, weight: .bold))
            .tracking(0.5)
            .foregroundStyle(live ? .white : PB.caution)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(live ? PB.ink : PB.caution.opacity(0.15), in: Capsule())
    }

    private func stat(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label.uppercased())
                .font(.system(size: 10, weight: .semibold))
                .tracking(0.8)
                .foregroundStyle(PB.secondary)
            Text(value)
                .font(.subheadline.weight(.semibold).monospacedDigit())
                .foregroundStyle(PB.ink)
                .lineLimit(2)
        }
    }

    private func landedPriceError(_ provider: BakeoffProviderStat) -> String {
        guard let accuracy = provider.priceAccuracyRatePpm else { return "No data yet" }
        let error = 100.0 - Double(accuracy) / 10_000.0
        return String(format: "%.1f%%", max(0, error))
    }

    private var replayCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            PB.sectionLabel("Replay captures")
            Text("Re-runs recent captures through every provider at this stage and records fresh scores.")
                .font(.subheadline)
                .foregroundStyle(PB.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Button("Replay captures") {
                Task { await replay() }
            }
            .buttonStyle(PBOutlineButtonStyle())
            .disabled(isReplaying)
            if isReplaying {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Replaying…")
                        .font(.footnote)
                        .foregroundStyle(PB.secondary)
                }
            } else if let replayStatus {
                Text(replayStatus)
                    .font(.footnote)
                    .foregroundStyle(PB.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func load() async {
        do {
            summary = try await OrchestratorClient.shared.fetchBakeoffSummary(stage: stage)
            if errorMessage != nil { errorMessage = nil }
        } catch {
            errorMessage = pbErrorMessage(error)
        }
        isLoading = false
    }

    private func replay() async {
        guard !isReplaying else { return }
        isReplaying = true
        defer { isReplaying = false }
        do {
            let result = try await OrchestratorClient.shared.replayBakeoff(limit: 20)
            replayTrigger += 1
            replayStatus = "Replayed \(result.replayedCaptures) captures · \(result.providerRunsRecorded) provider runs recorded."
            await load()
        } catch {
            errorMessage = pbErrorMessage(error)
        }
    }
}
