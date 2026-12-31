// Minimal TS replacement for net.minecraft.ChatFormatting values used by Baritone commands.

export const ChatFormatting = {
  RED: 'RED',
  GRAY: 'GRAY',
  DARK_GRAY: 'DARK_GRAY',
  WHITE: 'WHITE'
} as const

export type ChatFormatting = typeof ChatFormatting[keyof typeof ChatFormatting]
