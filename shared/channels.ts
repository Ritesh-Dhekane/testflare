export const CHANNELS = ['dev', 'qa', 'release'] as const
export type Channel = (typeof CHANNELS)[number]
