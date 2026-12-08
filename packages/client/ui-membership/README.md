---
description: "Read membership status and the usage receipt for a conversation turn."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-membership

English | [中文](README.zh.md)

## Summary

Read membership status and the usage receipt for a conversation turn.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Open the account menu to inspect the current member. Open a completed turn to look up its own request. A failed receipt read leaves the amount unknown.

<a id="understand-the-implementation"></a>
## Understand the implementation

The Client associates a read with the current account. The Host checks the captured member and revision when it retrieves the operation or usage receipt.

The [subsystem reference](../../../docs/subsystems/membership.md) describes the service interface.

<a id="model-experience"></a>
## Model Experience

### Account and receipt views

#### What the model sees

The account menu and its usage receipts appear in the Client. Opening the `sidebar.account` menu does not add a tool result to the conversation.

#### Token effect

Changing the selected account discards pending reads. The Client adds no model messages for a menu action.

#### KV Cache effect

Account reads leave the model request prefix unchanged.

## Known Limitations and Deferred Work

- A missing receipt cannot establish a charge or a zero amount.

<a id="dev-note"></a>
### Dev Note

None.
