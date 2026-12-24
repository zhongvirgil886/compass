import { registerHooks } from "node:module";
import { existsSync } from "node:fs";

// Node 24 runs the same server-only TypeScript services as the Web process.
// Resolve their extensionless imports and JSON inside this Web tree only.
const root = new URL("../src/", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(root)) {
      if (specifier === "server-only")
        return next(specifier, { ...context, conditions: [...context.conditions, "react-server"] });
      if (specifier.startsWith(".")) {
        if (specifier.endsWith(".json"))
          return next(specifier, { ...context, importAttributes: { type: "json" } });
        for (const suffix of [".ts", "/index.ts"]) {
          const file = new URL(specifier + suffix, context.parentURL);
          if (file.href.startsWith(root) && existsSync(file)) return next(file.href, context);
        }
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(new URL("../", import.meta.url).href) && url.endsWith(".json"))
      return next(url, { ...context, importAttributes: { type: "json" } });
    return next(url, context);
  },
});
