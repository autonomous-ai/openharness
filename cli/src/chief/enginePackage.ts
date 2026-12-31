/** npm's per-platform archive integrity and the executable from the signed release manifest.
 *  The registry supplies bytes only. Neither a tag nor a hash fetched at install time can change the pin.
 */
const VERSION = '2.1.358'

export interface EnginePackage {
  version: string
  url: string
  binary: 'claude' | 'claude.exe'
  integrity: string
  sha256: string
  bytes: number
  /** A version a later release can keep using during its download, pinned just as strictly. */
  previous?: Pick<EnginePackage, 'version' | 'bytes' | 'sha256'>
}

const releases: Record<string, Pick<EnginePackage, 'integrity' | 'sha256' | 'bytes' | 'previous'>> = {
  'darwin-arm64': {
    integrity: 'sha512-ygAGn2BPSlrr3kACiuPG5P3keIb4MEJaUFVWIdquH2Y+3cTrIwWKCowp1HqBfQi3UUS+q0YCMK0v3LqucM0Q2A==',
    sha256: '82c0947e258f28cc8531d6d37fb367f06f2731c9bc06368a54038250c34b8d89', bytes: 339_743_312,
  },
  'darwin-x64': {
    integrity: 'sha512-4+KFh39Rxp5rUTftGUZS4abMb0rtfyhvRVd/6NWoktIBsE+lmfMMVMmGipq1NKS+oUIRRyvpqfkBM54PYA9quw==',
    sha256: 'eecc86ad5372e942031159798bd6a37d2652a57fc750fabde95469ee72310870', bytes: 318_247_952,
  },
  'linux-arm64': {
    integrity: 'sha512-Ygp6cwBQruDgABJMGuNqU9vzBke06TY2XnS6TWr+7LgQfiKSBwqrrTFmKCICdVQRZIw1+Z8OToxAMqvUq+caEg==',
    sha256: '8e28298e689f84b8fbe66f09ecf9acade601a50383a2bf4631bb33dd1c21c401', bytes: 350_676_552,
  },
  'linux-x64': {
    integrity: 'sha512-hJzq7K+oWwLZAe6VlpCAvk2WE3ZQKybzSveBE3a+9VD5ICQHkoc+J5wu1aiabJuTafMImHES9i9CQYI6LfF1KA==',
    sha256: 'b4867406bbf4053e627d466a46dde08b509962e4f0cd240deefc08ed440617d5', bytes: 326_460_080,
  },
  'linux-arm64-musl': {
    integrity: 'sha512-5Pep2fW9+VIUCm02ZZGPMealGtbLFRvCQQFboxEml0q3SxGb4UXFzBtRb5LKW27aqBVRjmW40K/06P6ADmOGdA==',
    sha256: 'a2230d0f55f27861ab333ed08f6ca78b995e67e7834e4de0f19c07c3f909ae96', bytes: 341_996_568,
  },
  'linux-x64-musl': {
    integrity: 'sha512-4tCEWyxuCRkLzTjMtkGpLcbHZPBKBbZ0Wv/EgXGQEln1CGYOmo1Vv6lJ50dzXUAMryX0qF7YQp/BMDDna7eqxA==',
    sha256: 'ef4c574a90b1cfe128cd39f4a607567fad10312e130db64057e9a60ed3c4c3ac', bytes: 317_101_264,
  },
  'win32-x64': {
    integrity: 'sha512-b9yS5gEnQTGbNsu3FIhbqlgQ9g7Yplc9VCZWuOHR2Y4Wc996iZ/u8+3BE8W2IkPGn0+iqnaX/7gQ+NZbL3OHGA==',
    sha256: '3aa9da6362ba934b2fd096415918aab8281aa8c9d0fd03341477de9fbfaf5454', bytes: 328_540_832,
  },
  'win32-arm64': {
    integrity: 'sha512-+49l2YkBogKLJ8BRJD4VqlEIyvonG7vhBbvnN4OM09Pjd8XiIo3/aPL+nqFIJG4TW9Y18brgp6+AH8H4NNX0IQ==',
    sha256: 'bc9602da2682680a21fdd6452c4abf99551d1cb2b119401a739c87b6fb370c1e', bytes: 348_887_200,
  },
}

export function enginePackage(platform: NodeJS.Platform, arch: string, musl: boolean): EnginePackage | undefined {
  const target = `${platform}-${arch}${platform === 'linux' && musl ? '-musl' : ''}`
  const release = releases[target]
  if (!release) return undefined
  const name = `claude-code-${target}`
  return {
    ...release, version: VERSION, binary: platform === 'win32' ? 'claude.exe' : 'claude',
    url: `https://registry.npmjs.org/@anthropic-ai/${name}/-/${name}-${VERSION}.tgz`,
  }
}
