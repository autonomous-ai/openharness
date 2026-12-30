/** Made-up keys of every form the mask knows, joined as the test runs, so that no line of source holds one for a scanner to flag. */
export const fake = (...parts: string[]): string => parts.join('')
export const HEX = '8f14e45fceea167a5a36dedd4bea2543'
export const MIXED = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY'

export const KEYS: ReadonlyArray<readonly [name: string, key: string]> = [
  ['OpenAI', fake('sk-', 'proj-', MIXED)],
  ['Anthropic', fake('sk-', 'ant-api03-', MIXED, '-', MIXED)],
  ['ElevenLabs', fake('sk', '_', HEX, HEX.slice(0, 16))],
  ['xAI', fake('xai', '-', MIXED, MIXED)],
  ['Groq', fake('gsk', '_', MIXED, MIXED.slice(0, 20))],
  ['Hugging Face', fake('hf', '_', MIXED)],
  ['Replicate', fake('r8', '_', MIXED)],
  ['Google', fake('AI', 'za', MIXED, 'abc')],
  ['Google OAuth', fake('ya', '29.', MIXED, '-', MIXED)],
  ['a Google client', fake('GOC', 'SPX-', MIXED.slice(0, 28))],
  ['an AWS access key', fake('AK', 'IA', 'IOSFODNN7EXAMPLE')],
  ['an AWS secret key', fake('wJalrXUtnFEMI', '/K7MDENG/', 'bPxRfiCYEXAMPLEKEY')],
  ['DigitalOcean', fake('dop', '_v1_', HEX, HEX)],
  ['Databricks', fake('da', 'pi', HEX)],
  ['GitHub', fake('gh', 'p_', MIXED, 'abcd')],
  ['GitHub, fine-grained', fake('github', '_pat_', MIXED)],
  ['GitLab', fake('gl', 'pat-', MIXED.slice(0, 20))],
  ['a GitLab runner', fake('gl', 'rt-', MIXED.slice(0, 20))],
  ['Slack, a bot', fake('xo', 'xb-', '000000000000-0000000000000-', MIXED.slice(0, 24))],
  ['Slack, an app', fake('xa', 'pp-1-', 'A0000000000-0000000000000-', HEX)],
  ['npm', fake('np', 'm_', MIXED, 'abcd')],
  ['PyPI', fake('py', 'pi-', MIXED, MIXED)],
  ['SendGrid', fake('SG', '.', MIXED.slice(0, 22), '.', MIXED, 'abcdefghijk')],
  ['Stripe', fake('sk', '_live_', MIXED.slice(0, 24))],
  ['a Stripe webhook', fake('wh', 'sec_', MIXED)],
  ['Telegram', fake('123456789', ':AA', MIXED, 'x')],
  ['Tailscale', fake('ts', 'key-auth-', MIXED)],
  ['Vault', fake('hv', 's.', MIXED)],
  // How random it looks goes by the word before it: "shop" shares no letter with the hex, "decade" shares all of its own.
  ['a service of one\'s own', fake('shop', '_', HEX)],
  ['one of such a service whose name is like hex', fake('decade', '_', HEX)],
  ['a long one of such a service', fake('cafe', '_', HEX, HEX)],
  ['a JWT', fake('eyJhbGciOiJIUzI1NiJ9', '.eyJzdWIiOiJmYWtlIn0.', 'ZmFrZS1zaWduYXR1cmU')],
]
