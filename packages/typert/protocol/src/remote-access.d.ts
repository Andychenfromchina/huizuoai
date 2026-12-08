/**
 * Resources of Remote access control: the built-in identity-less `global`
 * resource and one resource per identity of a kind declared in
 * `TypertResourceMap`. Resources are independent: access to one resource
 * implies no access to any other.
 * @module @deepseek-ai/dsh-typert-protocol/remote-access
 */
import type { TypertResourceId, TypertResourceMap } from './types.ts'
type AccessResourceFor<Resources> = {
  readonly kind: 'global'
} | {
  [Kind in Extract<keyof Resources, string>]: {
    readonly kind: Kind
    readonly id: TypertResourceId<Resources[Kind]>
  };
}[Extract<keyof Resources, string>]
/** One resource kind: the built-in `global` kind or a declared kind. */
export type RemoteAccessResourceKind = RemoteAccessResource['kind']
/**
 * One resource a call or forwarded event touches: `global`, or one identity
 * of a declared kind. Identities are wire values, read before any lookup
 * resolves or validates them.
 */
export type RemoteAccessResource = AccessResourceFor<TypertResourceMap>
/**
 * The resource variant of one kind: `{ kind: 'global' }` for `global`, else
 * that kind with its identity.
 * @template K - the resource kind to select.
 */
export type RemoteAccessResourceOf<K extends RemoteAccessResourceKind> = Extract<RemoteAccessResource, {
  readonly kind: K
}>
export {}
//# sourceMappingURL=remote-access.d.ts.map
