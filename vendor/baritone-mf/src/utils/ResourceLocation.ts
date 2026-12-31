// Minimal TS replacement for net.minecraft.resources.ResourceLocation parsing used by commands.

const NAMESPACE_PATTERN = /^[a-z0-9_.-]*$/
const PATH_PATTERN = /^[a-z0-9/._-]*$/

export class ResourceLocation {
  readonly namespace: string
  readonly path: string

  constructor (namespace: string, path: string) {
    if (!NAMESPACE_PATTERN.test(namespace)) {
      throw new Error(`Non [a-z0-9_.-] character in namespace of location: ${namespace}`)
    }
    if (!PATH_PATTERN.test(path)) {
      throw new Error(`Non [a-z0-9/._-] character in path of location: ${path}`)
    }
    this.namespace = namespace
    this.path = path
  }

  static parse (location: string): ResourceLocation {
    const colon = location.indexOf(':')
    if (colon === -1) {
      return new ResourceLocation('minecraft', location)
    }
    const namespace = location.slice(0, colon)
    const path = location.slice(colon + 1)
    return new ResourceLocation(namespace === '' ? 'minecraft' : namespace, path)
  }

  static tryParse (location: string): ResourceLocation | null {
    try {
      return ResourceLocation.parse(location)
    } catch {
      return null
    }
  }

  toString (): string {
    return `${this.namespace}:${this.path}`
  }
}
