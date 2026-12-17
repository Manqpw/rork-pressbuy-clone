// Config.swift - Auto-generated at build time
// Virtual read-only view of public environment variables available to Swift code.
//
// Rork owns this file and rewrites it from the project's EXPO_PUBLIC_ and
// RORK_PUBLIC_ envs on every build. Anything else added here is dropped and
// the build fails with "type 'Config' has no member". Put the app's own
// constants in their own file, such as AppConstants.swift. To add a key, run
// `rork env set RORK_PUBLIC_<NAME>=<value> --client`.
//
// The string literals below are INTENTIONALLY EMPTY: the real values are
// injected at iOS build time. To find a value at agent-time, look up the env
// name in the project's .env file or with `rork env`.

import Foundation

enum Config {
    nonisolated static let EXPO_PUBLIC_PROJECT_ID = ""
    nonisolated static let EXPO_PUBLIC_RORK_API_BASE_URL = ""
    nonisolated static let EXPO_PUBLIC_RORK_APP_KEY = ""
    nonisolated static let EXPO_PUBLIC_RORK_AUTH_URL = ""
    nonisolated static let EXPO_PUBLIC_RORK_FUNCTIONS_URL = ""
    nonisolated static let EXPO_PUBLIC_RORK_TOOLKIT_SECRET_KEY = ""
    nonisolated static let EXPO_PUBLIC_SUPABASE_ANON_KEY = ""
    nonisolated static let EXPO_PUBLIC_SUPABASE_URL = ""
    nonisolated static let EXPO_PUBLIC_TEAM_ID = ""
    nonisolated static let EXPO_PUBLIC_TOOLKIT_URL = ""

    nonisolated static let allValues: [String: String] = [
        "EXPO_PUBLIC_PROJECT_ID": EXPO_PUBLIC_PROJECT_ID,
        "EXPO_PUBLIC_RORK_API_BASE_URL": EXPO_PUBLIC_RORK_API_BASE_URL,
        "EXPO_PUBLIC_RORK_APP_KEY": EXPO_PUBLIC_RORK_APP_KEY,
        "EXPO_PUBLIC_RORK_AUTH_URL": EXPO_PUBLIC_RORK_AUTH_URL,
        "EXPO_PUBLIC_RORK_FUNCTIONS_URL": EXPO_PUBLIC_RORK_FUNCTIONS_URL,
        "EXPO_PUBLIC_RORK_TOOLKIT_SECRET_KEY": EXPO_PUBLIC_RORK_TOOLKIT_SECRET_KEY,
        "EXPO_PUBLIC_SUPABASE_ANON_KEY": EXPO_PUBLIC_SUPABASE_ANON_KEY,
        "EXPO_PUBLIC_SUPABASE_URL": EXPO_PUBLIC_SUPABASE_URL,
        "EXPO_PUBLIC_TEAM_ID": EXPO_PUBLIC_TEAM_ID,
        "EXPO_PUBLIC_TOOLKIT_URL": EXPO_PUBLIC_TOOLKIT_URL,
    ]
}
