# Engineering standards checklist

Checked by the Standards agent on every task diff. A rule only applies when the diff touches
what it covers (UI rules apply to frontend code, and so on).

## General (every codebase)
- No secrets, tokens, passwords or private keys in code, config, tests or logs.
- No calls to proprietary frontier model providers from the factory's own runtime.
- New behaviour has automated tests; existing tests are not deleted or weakened to make them pass.
- Follow the existing code style, naming and folder structure of the repository.
- Public functions and API routes validate their inputs and fail with a clear error (no silent failures).
- No dead code, commented-out blocks or leftover debug output.
- A committed `.npmrc` may only name the registry; an auth token belongs in the home-folder `.npmrc`, never in the project.

## UI: Sunset UI (applies when the repo depends on the Sunset UI package)
Every screen uses Sunset. Its components cannot be restyled; that is deliberate.
- Components come from the Sunset UI package. No other component kit, other icon sets, or copied component
  source (e.g. `components/ui`). Never copy Sunset's source into the app.
- NEVER pass `className`, `style`, `asChild` or `render` to a Sunset component, nor styling under other names
  (`wrapperStyle`, `classNames`, className inside toast options). Do layout by wrapping in your own element or with
  layout components/props: Page, PageHeader, Section, Grid + GridItem (12 cols), Stack.
- No raw colours (hex, rgb(), named) in JSX or CSS. Read tokens with `var(--sunset-status-success|warning|info)`
  (+ `-foreground`, `-subtle`, `-subtle-foreground`) and `--sunset-destructive` / `--sunset-destructive-subtle`.
  Never SET any `--sunset-*` or `--sn-*` variable.
- No Tailwind arbitrary values (e.g. `w-[13px]`) in own classNames.
- Do not target Sunset internals from CSS (its internal classes, `data-slot` attributes, DOM structure).
- The app root renders `SunsetProvider` once; its stylesheet is imported once at the entry point.
- Controlled props come in pairs: `checked`+`onCheckedChange`, `value`+`onValueChange`, `open`+`onOpenChange`
  (or use `defaultChecked` / `defaultValue` / `defaultOpen`).
- A trigger (DialogTrigger, PopoverTrigger, TooltipTrigger...) wraps a Sunset control (Button, Toggle, input), never
  the app's own `<button>`, `<a>`, `<input>` or `<select>`.
- No dialog inside a dialog, no drawer inside a drawer.
- Icons: picture icons use `weight="duotone"`; glyph icons take no weight. (warning)
- Do not set `gap` on own elements; do not set a Card's width or height from a wrapper. (warning)
- Tests that open a dialog, menu or select wrap the test in `SunsetProvider`.
