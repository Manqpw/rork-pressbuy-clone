import SwiftUI

struct SignInView: View {
    @Environment(AuthManager.self) private var auth

    var body: some View {
        ZStack {
            PB.canvas.ignoresSafeArea()
            VStack(alignment: .leading, spacing: 20) {
                Spacer(minLength: 24)
                PB.sectionLabel("PressBuy")
                Text("Orders")
                    .font(.system(size: PB.titleSize, weight: .bold))
                    .foregroundStyle(PB.ink)
                Text("PressBuy buys what you find on screen: screenshot or link an item, check the true landed total, confirm once, and track it on your Dynamic Island.")
                    .font(.body)
                    .foregroundStyle(PB.secondary)
                    .fixedSize(horizontal: false, vertical: true)

                VStack(spacing: 12) {
                    Button {
                        Task { await auth.signIn(provider: "apple") }
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: "apple.logo")
                            Text("Continue with Apple")
                        }
                    }
                    .buttonStyle(PBCapsuleButtonStyle(filled: PB.ink, foreground: .white))
                    .disabled(auth.isSigningIn)
                    .pbPressFeedback()

                    Button {
                        Task { await auth.signIn(provider: "google") }
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: "g.circle")
                            Text("Continue with Google")
                        }
                    }
                    .buttonStyle(PBOutlineButtonStyle())
                    .disabled(auth.isSigningIn)
                }

                if auth.isSigningIn {
                    HStack(spacing: 10) {
                        ProgressView()
                        Text("Signing in…").font(.subheadline).foregroundStyle(PB.secondary)
                    }
                }
                Spacer()
            }
            .padding(24)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .alert("Sign-in problem", isPresented: Binding(
            get: { auth.showError },
            set: { auth.showError = $0 }
        )) {
            Button("OK", role: .cancel) { auth.showError = false }
        } message: {
            Text(auth.errorMessage)
        }
    }
}
