# marketatlas frontend

Not built yet. This is the planned stack.

## Libraries

- **shadcn/ui**: base components (ui.shadcn.com)
- **Better Auth UI**: sign-in / sign-up screens, shadcn version (better-auth-ui.com)
- **MapLibre GL JS**: zone map (maplibre.org)
- **react-map-gl**: React wrapper for MapLibre (visgl.github.io/react-map-gl)
- **Recharts**: charts, used by shadcn Charts (recharts.org)
- **TanStack Table**: tables, used by the shadcn Data Table (tanstack.com/table)
- **react-day-picker**: calendar and date range picker, used by shadcn Calendar (daypicker.dev)
- **cmdk**: combobox and command menu, used by shadcn Combobox / Command (cmdk.paco.me)

## Screens

| Screen | Components |
|---|---|
| Config editor | Zone map (MapLibre), market/theme multi-select (Combobox / Command) |
| Report request | Date Range Picker (Calendar + Popover), status badge (queued / running / done) |
| Reports list | Data Table |
| Spike history | Charts: daily story counts with spike days marked |
| Monitors | Card + Switch (on/off) |
