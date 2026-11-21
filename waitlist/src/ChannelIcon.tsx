import { siDiscord, siSlack, siTelegram } from "simple-icons";

export type Channel = "Slack" | "Discord" | "Telegram" | "Email";

const BRAND = { Slack: siSlack.path, Discord: siDiscord.path, Telegram: siTelegram.path } as const;

/** Channel mark. Brand shapes are unchanged; colour is set per channel in CSS via `data-channel`. */
export function ChannelIcon({ channel, size = 20 }: { channel: Channel; size?: number }) {
  if (channel === "Email") {
    return (
      <svg className="channel-icon" data-channel={channel} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="m3.5 6.5 8.5 6.5 8.5-6.5" />
      </svg>
    );
  }
  return (
    <svg className="channel-icon" data-channel={channel} width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
      <path d={BRAND[channel]} />
    </svg>
  );
}
