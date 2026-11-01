# Build90 membership native source

These are the four exact Swift inputs used for the reviewed login-account protocol repair. MembershipStore.swift contains the repair; the other three sources retain their previously reviewed bytes. They are archived here with the released source, without changing the already signed application or rebuilding it.

Original successful production compiler invocation, from this directory (local cache and output paths may be chosen by the builder):

```sh
mkdir -p cache/swift
xcrun swiftc -sdk "$(xcrun --show-sdk-path)" -target arm64-apple-macosx13.5 -O -module-cache-path cache/swift MembershipStore.swift CredentialStore.swift MembershipPipe.swift main.swift -o BaishangMembershipStore
```

The full desktop application requires macOS 15.0 or later; the helper target does not establish desktop support for macOS 13. This command produces an unsigned helper. The released helper has a separate Developer ID signature, notarization, and application packaging record.

Source hashes and exact binary lineage are recorded in `source-manifest.json`. Real membership login remains a distinct runtime check.
