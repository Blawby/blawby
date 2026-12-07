import ExpoModulesCore
import StoreKit

public class StorefrontModule: Module {
  public func definition() -> ModuleDefinition {
    Name("Storefront")

    // The App Store storefront's country (ISO 3166-1 alpha-3, "USA"), or nil when this session has none.
    AsyncFunction("countryCode") { () async -> String? in
      await StoreKit.Storefront.current?.countryCode
    }
  }
}
