# A2UI Swift implementation

This directory contains the official native Apple client implementation for A2UI
(Agent-to-User Interface), supporting iOS and iPadOS 17+ and macOS 14+.

For the platform-agnostic protocol specifications and guidelines, see
[specification/v0_9_1/docs/a2ui_protocol.md](../specification/v0_9_1/docs/a2ui_protocol.md) and
[specification/v1_0/docs/a2ui_protocol.md](../specification/v1_0/docs/a2ui_protocol.md).

---

## Installation

Add this repository to your `Package.swift` dependencies using Swift Package Manager:

```swift
dependencies: [
  .package(url: "https://github.com/a2ui-project/a2ui", .upToNextMinor(from: "0.13.0")),
],
targets: [
  .target(
    name: "YourApp",
    dependencies: [
      .product(name: "A2UISwiftCore", package: "a2ui"),
      .product(name: "A2UISwiftUI", package: "a2ui"),
      .product(name: "BasicCatalog", package: "a2ui"),
      .product(name: "BasicCatalogSwiftUI", package: "a2ui"),
    ]
  ),
]
```

In Xcode, open `File > Add Package Dependencies...`, enter `https://github.com/a2ui-project/a2ui`,
select version `0.13.0` (Up to Next Minor Version), and add the library products to your target.

Swift Package Manager derives the `package: "a2ui"` identifier from the repository URL rather than
the manifest's `name` field. `A2UISwiftCore` exposes the `A2UICore` and `A2UIJSON` modules for
`import`. Targets that do not use SwiftUI can depend on `A2UISwiftCore` and `BasicCatalog` alone.
See [core/README.md](core/README.md) and [swiftui/README.md](swiftui/README.md) for usage examples.

---

## Directory structure and modules

The Swift library packages are governed by root [Package.swift](../Package.swift):

- **[core/](core)** (`A2UISwiftCore` and `BasicCatalog` library products):
  - `A2UIJSON` (`core/Sources/A2UIJSON/`): Pure JSON Schema 2020-12 definitions and registries.
  - `A2UICore` (`core/Sources/A2UICore/`): Stateful runtime processing engine, message parsing,
    JSON pointer resolution, and data model bindings.
  - `BasicCatalog` (`core/Sources/BasicCatalog/`): Core component schemas and standard functions.
  - See [core/README.md](core/README.md) for details.
- **[swiftui/](swiftui)** (`A2UISwiftUI` and `BasicCatalogSwiftUI` library products):
  - `A2UISwiftUI` (`swiftui/Sources/A2UISwiftUI/`): Declarative SwiftUI rendering adapter layer.
  - `BasicCatalogSwiftUI` (`swiftui/Sources/BasicCatalog/`): Concrete SwiftUI component views.
  - See [swiftui/README.md](swiftui/README.md) for details.
- **[sample/](sample)** (`A2UISampleClient.xcodeproj`):
  - `A2UISampleClient`: Ready-to-run iOS Gallery Application built with SwiftUI for testing
    interactive streaming, data models, and progressive component rendering.
  - See [sample/README.md](sample/README.md) for instructions.

---

## Building and running tests

All library targets and unit test suites are managed via Swift Package Manager at the monorepo root:

```bash
# Build library targets:
swift build

# Execute unit tests:
swift test

# Or run via script:
./swift/run_tests.sh
```

---

## Formatting locale

`formatNumber`, `formatCurrency` and `pluralize` use `BasicFunctions.defaultLocale` (`en_US`) by
default, like the web and Dart implementations, so their output doesn't depend on the device
locale. To format for another locale, build the catalog with it:

```swift
let catalog = BasicCatalog.makeCatalog(version: .v10, locale: Locale(identifier: "de_DE"))
// SwiftUI:
let swiftUICatalog = BasicCatalogImplementation.makeCatalog(version: .v10, locale: .current)
```

## Plural selection

`BasicCatalog` uses Foundation by default for `pluralize`. Set its language with
`PluralizeFunction(locale: Locale(identifier: "ar"))`, or omit the locale to use
`BasicFunctions.defaultLocale` (`en_US`). Applications can continue to supply their own
`PluralResolver`.

The function uses Foundation's public localized formatting API and the package's bundled
`PluralCategories.stringsdict`. This single, unlocalized resource contains category names, not
translations or language rules. Keep it outside `.lproj` directories and include the SwiftPM resource
bundle when distributing the library. Server-provided text is selected after category resolution and
is never evaluated as a format string. Missing category text falls back to `other`.

Plural rules and numeric boundary behavior follow the installed operating system, including for
fractional and very large counts. They are not pinned to an ICU release and may differ from Web
`Intl.PluralRules`. Non-finite numbers return `other`.

## Opening links

`openUrl` checks the URL against the surface's URL security policy as a navigation URL and passes
the allowed URL, possibly rewritten by the policy and resolved against the function's `baseURL`, to
the `OpenURLHandler` the catalog was built with. A blocked URL never reaches the handler and is
reported with the code `URL_BLOCKED`. Without a handler, as in `makeCatalog(version:)` and
`allCatalogs`, it opens nothing. On iOS:

```swift
final class SystemURLOpener: OpenURLHandler {
  func open(_ url: URL) {
    Task { @MainActor in UIApplication.shared.open(url) }
  }
}

let urlOpener = SystemURLOpener()  // Keep this alive, e.g. in your view model.
let catalog = BasicCatalog.makeCatalog(version: .v10, openURLHandler: urlOpener)
```

The handler is the place for presentation, such as a confirmation, not for security decisions.
To limit where links may go, pass a policy to the processor:

```swift
let policy = try AllowlistURLSecurityPolicy(
  media: ["cdn.example.com"],
  navigation: ["*.example.com"]
)
let processor = MessageProcessor(catalog: catalog, urlSecurityPolicy: policy)
```

The policy also applies to media URLs such as `Image.url`. Blocked media URLs are published,
redacted, on `MessageProcessor.urlBlockedPublisher`. Blocked `openUrl` calls are not published
there; the processor's `actionHandler` receives an error with the code `URL_BLOCKED`.

The catalog holds the handler weakly, following the delegate pattern, so it never creates a retain
cycle. Keep a strong reference to the handler outside the catalog, for example in the view or view
model that owns the `MessageProcessor`, or share one instance across the app. If nothing else
holds it, it is released and links stop opening.

In SwiftUI, `BasicCatalogImplementation.makeCatalog(version:locale:openURLHandler:)` takes the same
handler. Pass that catalog to both `MessageProcessor` and `Surface`, since
`Catalog<ComponentImplementation>` conforms to `CatalogProtocol`. If you use separate catalogs, give
`openURLHandler` to the `MessageProcessor` catalog, because that is where functions run.

### Markdown links

`A2UIText` renders Markdown link syntax as plain text unless you opt in with
`.environment(\.a2uiMarkdownURLOptions, .links)`. Then a link whose target the surface's policy
allows as navigation becomes tappable, and a blocked one stays plain text. Tapped links open
through SwiftUI's `openURL` environment action, not the `OpenURLHandler`, so set
`.environment(\.openURL, OpenURLAction { ... })` on the `Surface` to confirm or route them.

## Styling Basic Catalog components

`BasicCatalogSwiftUI` has style protocols for some Basic Catalog components, in the spirit of
SwiftUI's `ButtonStyle`: `A2UIButtonStyle`, `A2UICardStyle` and `A2UITextFieldStyle`. Set a style
on a `Surface` or any view above it, and every matching component below uses it:

```swift
struct UnderlinedTextFieldStyle: A2UITextFieldStyle {
  func makeBody(configuration: Configuration) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      configuration.label?
        .font(.caption)
        .foregroundStyle(.secondary)
      configuration.field
        .padding(.vertical, 6)
        .overlay(alignment: .bottom) {
          Rectangle()
            .frame(height: 1)
            .foregroundStyle(configuration.hasError ? Color.red : Color.secondary)
        }
      configuration.checkMessage
    }
    .opacity(configuration.isDisabled ? 0.5 : 1)
  }
}

Surface.makeWithBasicCatalogs(viewModel: viewModel)
  .a2uiTextFieldStyle(UnderlinedTextFieldStyle())
```

A text field style lays out the whole field: the label, the input and the check message.
`configuration.field` is the input control, bound to the component's `value` and carrying its
accessibility label and identifier, so render it once. `configuration.checkMessage` shows the
message of a failing check, as the default style does; leave it out to show
`configuration.errorMessage` your own way. Styles can read `@Environment` values, such as
`\.colorScheme`.

## Agent guidelines and coding standards

For AI agents and contributors working in this directory hierarchy:

- **[AGENTS.md](AGENTS.md)**: Authoritative agent rule file for target boundaries,
  spec compliance hierarchy, and verification protocols.
- **[CODING_STANDARDS.md](CODING_STANDARDS.md)**: Coding standards, safe optional handling,
  and Swift Testing patterns.
- **[.agents/skills/coding-principles/subskills/swift/](../.agents/skills/coding-principles/subskills/swift/INDEX.md)**:
  Progressive discovery router and coding standards subskills for Swift development.
