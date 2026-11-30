export type Badge = { model: string; label: string; why: string } | null

declare module 'claude-code' {
  interface PluginState {
    'routing-spike': { badge: Badge }
  }
}
