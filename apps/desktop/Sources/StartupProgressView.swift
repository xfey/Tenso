import AppKit

/// Estimated progress, with the same action-strong color as the shared Web UI.
/// A custom track keeps the brand color independent of macOS Accent Color.
@MainActor final class StartupProgressView: NSView {
    var doubleValue: Double = 0 {
        didSet {
            needsDisplay = true
            setAccessibilityValue(doubleValue)
        }
    }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        setAccessibilityElement(true)
        setAccessibilityRole(.progressIndicator)
        setAccessibilityLabel(NativeLanguage.text("Preparing Tenso"))
        setAccessibilityMinValue(0)
        setAccessibilityMaxValue(1)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override var intrinsicContentSize: NSSize { NSSize(width: 260, height: 4) }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func draw(_ dirtyRect: NSRect) {
        let track = NSBezierPath(roundedRect: bounds, xRadius: 2, yRadius: 2)
        NSColor(srgbRed: 232 / 255, green: 238 / 255, blue: 234 / 255, alpha: 1).setFill()
        track.fill()
        NSGraphicsContext.saveGraphicsState()
        track.addClip()
        NSColor(srgbRed: 8 / 255, green: 121 / 255, blue: 95 / 255, alpha: 1).setFill()
        NSBezierPath(roundedRect: NSRect(x: bounds.minX, y: bounds.minY,
            width: bounds.width * min(1, max(0, doubleValue)), height: bounds.height),
            xRadius: 2, yRadius: 2).fill()
        NSGraphicsContext.restoreGraphicsState()
    }
}
