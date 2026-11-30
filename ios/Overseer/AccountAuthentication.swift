import FirebaseAuth
import FirebaseCore
import Foundation
import GoogleSignIn
import SwiftUI
import UIKit

@MainActor
final class AccountAuthenticationStore: ObservableObject {
    @Published private(set) var user: User?
    @Published private(set) var isLoading: Bool
    @Published private(set) var isWorking = false
    @Published private(set) var isAvailable: Bool
    @Published private(set) var error: String?

    private var authListener: AuthStateDidChangeListenerHandle?

    init() {
        let firebaseIsAvailable = FirebaseApp.app() != nil
        isAvailable = firebaseIsAvailable
        isLoading = firebaseIsAvailable
        guard firebaseIsAvailable else {
            error = "Firebase Authentication is unavailable. Check this app's Firebase configuration."
            return
        }

        authListener = Auth.auth().addStateDidChangeListener { [weak self] _, user in
            Task { @MainActor [weak self] in
                self?.user = user
                self?.isLoading = false
                self?.isAvailable = true
            }
        }
    }

    func signIn(email: String, password: String) {
        guard validate(email: email, password: password) else { return }
        perform { completion in
            Auth.auth().signIn(withEmail: email.trimmingCharacters(in: .whitespacesAndNewlines), password: password, completion: completion)
        }
    }

    func createAccount(email: String, password: String) {
        guard validate(email: email, password: password) else { return }
        perform { completion in
            Auth.auth().createUser(withEmail: email.trimmingCharacters(in: .whitespacesAndNewlines), password: password, completion: completion)
        }
    }

    func signInWithGoogle() {
        guard isAvailable else {
            error = "Firebase Authentication is unavailable. Check this app's Firebase configuration."
            return
        }
        guard let clientID = FirebaseApp.app()?.options.clientID, !clientID.isEmpty else {
            error = "Google Sign-In is not configured. Check the iOS OAuth client ID in GoogleService-Info.plist."
            return
        }
        guard let presenter = Self.presentingViewController() else {
            error = "A sign-in window is unavailable right now. Please try again."
            return
        }

        isWorking = true
        error = nil
        GIDSignIn.sharedInstance.configuration = GIDConfiguration(clientID: clientID)
        GIDSignIn.sharedInstance.signIn(withPresenting: presenter) { [weak self] result, cause in
            if let cause {
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.isWorking = false
                    self.error = Self.googleMessage(for: cause)
                }
                return
            }
            guard let googleUser = result?.user,
                  let idToken = googleUser.idToken?.tokenString else {
                Task { @MainActor [weak self] in
                    self?.isWorking = false
                    self?.error = "Google did not return an authentication token. Please try again."
                }
                return
            }

            let credential = GoogleAuthProvider.credential(
                withIDToken: idToken,
                accessToken: googleUser.accessToken.tokenString
            )
            Auth.auth().signIn(with: credential) { [weak self] _, authError in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.isWorking = false
                    if let authError { self.error = Self.message(for: authError) }
                }
            }
        }
    }

    func signOut() {
        guard isAvailable else { return }
        isWorking = true
        error = nil
        do {
            try Auth.auth().signOut()
            isWorking = false
        } catch {
            isWorking = false
            self.error = Self.message(for: error)
        }
    }

    func clearError() {
        error = nil
    }

    private func validate(email: String, password: String) -> Bool {
        let cleanEmail = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard cleanEmail.range(of: #"^[A-Z0-9a-z._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$"#, options: .regularExpression) != nil else {
            error = "Enter a valid email address."
            return false
        }
        guard password.count >= 6 else {
            error = "Enter a password with at least 6 characters."
            return false
        }
        guard isAvailable else {
            error = "Firebase Authentication is unavailable. Check this app's Firebase configuration."
            return false
        }
        error = nil
        return true
    }

    private func perform(_ action: @escaping (@escaping (AuthDataResult?, Error?) -> Void) -> Void) {
        isWorking = true
        error = nil
        action { [weak self] _, cause in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.isWorking = false
                if let cause { self.error = Self.message(for: cause) }
            }
        }
    }

    private static func message(for error: Error) -> String {
        let code = AuthErrorCode(rawValue: (error as NSError).code)
        let message: String
        switch code {
        case .emailAlreadyInUse:
            message = "An account already exists for this email. Try signing in instead."
        case .invalidEmail:
            message = "Enter a valid email address."
        case .weakPassword:
            message = "Choose a stronger password and try again."
        case .wrongPassword, .userNotFound:
            message = "The email or password is incorrect. Check your details and try again."
        case .invalidCredential:
            message = "Firebase Authentication rejected the credential. Check the selected sign-in method and try again."
        case .accountExistsWithDifferentCredential:
            message = "An account already exists for this email with a different sign-in method. Use the method you originally chose; no second account was created."
        case .credentialAlreadyInUse:
            message = "This Google account is already linked to another Overseer account. Sign in using that account first."
        case .networkError:
            message = "Firebase Authentication could not be reached. Check your connection and try again."
        case .tooManyRequests:
            message = "Too many attempts were made. Wait a little and try again."
        case .operationNotAllowed:
            message = "This sign-in method is not enabled for this Firebase project. Contact the project administrator."
        default:
            message = "Authentication failed: \(safeDescription(error.localizedDescription))"
        }
        return "\(message) (Firebase Auth error code \((error as NSError).code))."
    }

    private static func googleMessage(for error: Error) -> String {
        let nsError = error as NSError
        if nsError.domain == "com.google.GIDSignIn", nsError.code == -5 {
            return "Google sign-in was cancelled. You can try again or use email and password. (Google Sign-In error code -5)"
        }
        let domain = safeDomain(nsError.domain)
        let description = safeDescription(nsError.localizedDescription)
        return "Google sign-in failed: \(description) (\(domain), error code \(nsError.code))."
    }

    private static func safeDomain(_ value: String) -> String {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-")
        let safe = String(value.unicodeScalars.filter { allowed.contains($0) }.prefix(64))
        return safe.isEmpty ? "unknown provider" : safe
    }

    private static func safeDescription(_ value: String) -> String {
        var safe = value
        safe = safe.replacingOccurrences(of: #"https?://\S+"#, with: "[authorization URL]", options: .regularExpression)
        safe = safe.replacingOccurrences(of: #"(?i)\b(access_token|id_token|refresh_token|token|client_secret|code_verifier|authorization_code|code|credential)=([^&\s]+)"#, with: "$1=[redacted]", options: .regularExpression)
        safe = safe.replacingOccurrences(of: #"\b[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b"#, with: "[redacted token]", options: .regularExpression)
        safe = safe.replacingOccurrences(of: #"[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}"#, with: "[email]", options: [.regularExpression, .caseInsensitive])
        let compact = safe.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return String(compact.prefix(180)).isEmpty ? "No additional details were provided" : String(compact.prefix(180))
    }

    private static func presentingViewController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }),
              let root = scene.windows.first(where: \.isKeyWindow)?.rootViewController else { return nil }
        var presenter = root
        while let presented = presenter.presentedViewController { presenter = presented }
        return presenter
    }
}
