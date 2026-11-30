---
trigger: always_on
---

# UI & Icon Theme Rule (Light-First, No Overuse of Black)

- **Default Light Theme:** Both `mobile-pwa` and `mac-desktop` MUST default to a clean, bright **Light Mode** (`#FFFFFF`, `#F8FAFC`, `#F1F5F9` surfaces, `#0F172A` / `#334155` crisp text, `#E2E8F0` subtle borders).
- **Avoid Overusing Black / Dark Surfaces:** Do NOT use pure black (`#000000`, `bg-black`) or heavy dark slate (`bg-slate-950`, `bg-slate-900`) as primary backgrounds for panels, image containers, modals, or app icons. Use light neutral surfaces (`bg-slate-100`, `bg-slate-50`, `bg-white`) with high-contrast accents (e.g., warm amber `#F59E0B` or blue `#2563EB`).
- **Light App Icons:** All app icons (`icon.svg`, macOS `.icns`, Android `mipmap-*`) MUST use a light/bright background rather than a dark/black background.
