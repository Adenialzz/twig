#if os(iOS)
import SwiftUI
import UserNotifications

@MainActor
final class PushRegistration: NSObject, UIApplicationDelegate, ObservableObject {
    @Published var busy = false
    @Published var status = ""
    @Published var enabled = false
    private weak var api: TwigClient?

    func reset() {
        api = nil
        enabled = false
        busy = false
        status = ""
    }

    func toggle(_ client: TwigClient) async {
        guard !busy else { return }
        busy = true
        api = client
        if enabled {
            await upload("", to: client)
            return
        }
        do {
            let granted = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
            guard api === client else { return }
            if granted { UIApplication.shared.registerForRemoteNotifications() }
            else { busy = false; status = "请在系统设置中允许 Twig 通知。" }
        } catch { busy = false; status = error.localizedDescription }
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        guard let api, busy else { return }
        Task { await upload(token.map { String(format: "%02x", $0) }.joined(), to: api) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        busy = false
        status = error.localizedDescription
    }

    private func upload(_ token: String, to client: TwigClient) async {
        defer { if api === client { busy = false } }
        do {
            _ = try await client.post("api/push", JSONEncoder().encode(["token": token]))
            guard api === client else { return }
            enabled = !token.isEmpty
            status = enabled ? "本次登录有效，推送不包含对话正文。" : "已关闭任务通知。"
        } catch { status = error.localizedDescription }
    }
}
#endif
