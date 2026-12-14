import SwiftUI

struct ShareView: View {
    let extensionContext: NSExtensionContext?

    var body: some View {
        NavigationStack {
            VStack(spacing: 16) {
                Image(systemName: "square.and.arrow.up")
                    .font(.largeTitle)
                Text("Shared content received")
            }
            .padding()
            .navigationTitle("Share")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        extensionContext?.completeRequest(returningItems: nil)
                    }
                }
            }
        }
    }
}
