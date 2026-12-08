/** @type {import('tailwindcss').Config} */
// Colours are the web UI's tokens (src/global.css), plus the state colours (success, warning, info,
// neutral) for dots, notices and badges; docs/design.md lists them.
const token = (name) => `hsl(var(--${name}) / <alpha-value>)`
module.exports = {
  darkMode: 'class',
  content: ['./src/**/*.{ts,tsx}'],
  presets: [require('nativewind/preset')],
  theme: {
    extend: {
      colors: {
        border: token('border'),
        input: token('input'),
        ring: token('ring'),
        background: token('background'),
        foreground: token('foreground'),
        primary: { DEFAULT: token('primary'), foreground: token('primary-foreground') },
        secondary: { DEFAULT: token('secondary'), foreground: token('secondary-foreground') },
        destructive: { DEFAULT: token('destructive') },
        muted: { DEFAULT: token('muted'), foreground: token('muted-foreground') },
        accent: { DEFAULT: token('accent'), foreground: token('accent-foreground') },
        popover: { DEFAULT: token('popover'), foreground: token('popover-foreground') },
        card: { DEFAULT: token('card'), foreground: token('card-foreground') },
        success: { DEFAULT: token('success'), foreground: token('success-foreground') },
        warning: { DEFAULT: token('warning'), foreground: token('warning-foreground') },
        info: { DEFAULT: token('info'), foreground: token('info-foreground') },
        neutral: token('neutral'),
        label: {
          gray: token('label-gray'),
          red: token('label-red'),
          orange: token('label-orange'),
          amber: token('label-amber'),
          green: token('label-green'),
          teal: token('label-teal'),
          blue: token('label-blue'),
          indigo: token('label-indigo'),
          purple: token('label-purple'),
          pink: token('label-pink'),
        },
      },
      // The app's in-between sizes (Tailwind has xs 12, sm 14, base 16): meta lines, chips and badges 11;
      // column and section headers 12.5 (desktop); dense titles and text with a mouse 13; text on touch
      // screens 15. Size only, like text-[Npx]: line heights stay with the element. tailwind-merge knows
      // them (src/lib/utils.ts). title 17: a phone screen's header.
      fontSize: { meta: '11px', label: '12.5px', dense: '13px', touch: '15px', title: '17px' },
      // Widths of readable content and dialogs on wide screens: a settings page (720), a dialog (560), a wide
      // dialog with log lines (640).
      maxWidth: { content: '720px', dialog: '560px', 'dialog-lg': '640px' },
      width: { dialog: '560px', 'dialog-lg': '640px' },
      // The web UI's radius scale (shadcn: --radius 8 px × 0.6 / 0.8 / 1 / 1.4 / 1.8), in px so native resolves it too.
      borderRadius: { sm: '5px', md: '6px', lg: '8px', xl: '11px', '2xl': '14px' },
      // Geist on web and desktop (font files from scripts/web-vendor.mjs, @font-face in PlatformShell.web.tsx);
      // used as `web:font-sans`, so phones keep the system font.
      fontFamily: {
        sans: ['"Geist Variable"', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', '"SF Mono"', 'Menlo', 'Consolas', 'monospace'],
      },
    },
  },
  plugins: [require('tailwindcss-animate')],
}
