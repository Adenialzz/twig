#if os(iOS)
import SwiftUI
import VisionKit
import AVFoundation

struct Scanner: View {
    @Binding var host: String
    @Environment(\.dismiss) private var dismiss
    @State private var ready = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Group {
                if let error { ContentUnavailableView(error, systemImage: "qrcode.viewfinder") }
                else if ready {
                    Camera { value in
                        do {
                            let api = try TwigClient(address: value)
                            host = api.origin.absoluteString
                            dismiss()
                        } catch { self.error = "二维码不是 Twig 主机地址，请手动填写。" }
                    } failed: { error = $0 }
                } else { ProgressView() }
            }
            .navigationTitle("扫描 Mac 上的连接码")
            .toolbar { Button("取消") { dismiss() } }
            .task {
                guard DataScannerViewController.isSupported,
                      await AVCaptureDevice.requestAccess(for: .video),
                      DataScannerViewController.isAvailable else {
                    error = "无法使用相机，请手动输入地址。"
                    return
                }
                ready = true
            }
        }
    }
}

private struct Camera: UIViewControllerRepresentable {
    let found: (String) -> Void
    let failed: (String) -> Void
    final class Delegate: NSObject, DataScannerViewControllerDelegate {
        let found: (String) -> Void
        init(_ found: @escaping (String) -> Void) { self.found = found }
        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in items {
                if case let .barcode(code) = item, let value = code.payloadStringValue {
                    scanner.stopScanning()
                    found(value)
                    return
                }
            }
        }
    }
    func makeCoordinator() -> Delegate { Delegate(found) }
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])])
        scanner.delegate = context.coordinator
        Task { @MainActor in
            do { try scanner.startScanning() } catch { failed(error.localizedDescription) }
        }
        return scanner
    }
    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {}
    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Delegate) {
        scanner.stopScanning()
    }
}
#endif
