// DSH 0.1.2 recursive image projection retained for the internal Chat resource.
// The surrounding adapter and errors continue to use the Host's current dsh-llm.
export * from '@deepseek-ai/dsh-llm'

export function contentHasImage(content) {
	return content.some(block => block.type === 'image'
		|| block.type === 'tool-result' && contentHasImage(block.content))
}

function base64Length(bytes) {
	return Math.ceil(bytes / 3) * 4
}

function collectImageLengths(blocks, lengths, policy) {
	for (const block of blocks) if (block.type === 'image') {
		const bytes = policy.byteLength === void 0 ? block.attachment.bytes : policy.byteLength(block.attachment)
		lengths.push(policy.representation === 'base64' ? base64Length(bytes) : bytes)
	} else if (block.type === 'tool-result') collectImageLengths(block.content, lengths, policy)
}

function replaceOldestImages(blocks, remaining, placeholder) {
	let next
	for (const [index, block] of blocks.entries()) {
		if (block.type === 'image' && remaining.count > 0) {
			remaining.count -= 1
			next ??= blocks.slice(0, index)
			next.push({ type: 'text', text: placeholder(block.attachment) })
			continue
		}
		if (block.type === 'tool-result') {
			const content = replaceOldestImages(block.content, remaining, placeholder)
			if (content !== block.content) {
				next ??= blocks.slice(0, index)
				next.push({ ...block, content })
				continue
			}
		}
		next?.push(block)
	}
	return next ?? blocks
}

export function offloadedImagePrefixCount(lengths, policy) {
	const total = lengths.reduce((sum, bytes) => sum + bytes, 0)
	const excessCount = policy.maxImages === void 0 ? 0 : Math.max(0, lengths.length - policy.maxImages)
	const excessBytes = policy.maxBytes === void 0 ? 0 : Math.max(0, total - policy.maxBytes)
	if (excessCount === 0 && excessBytes === 0) return 0
	const countQuantum = policy.countQuantum ?? 1
	const byteQuantum = policy.byteQuantum ?? 1
	const removeCount = excessCount === 0 ? 0 : Math.ceil(excessCount / countQuantum) * countQuantum
	const removeBytes = excessBytes === 0 ? 0 : Math.ceil(excessBytes / byteQuantum) * byteQuantum
	let count = 0
	let removedBytes = 0
	for (const imageBytes of lengths) {
		if (count >= removeCount && (removeBytes === 0 || (byteQuantum === 1 ? removedBytes >= removeBytes : removedBytes > removeBytes))) break
		removedBytes += imageBytes
		count += 1
	}
	return count
}

export function offloadRequestImagesWithPolicy(messages, policy) {
	const lengths = []
	for (const message of messages) collectImageLengths(message.content, lengths, policy)
	const count = offloadedImagePrefixCount(lengths, policy)
	if (count === 0) return messages
	const remaining = { count }
	return messages.map(message => {
		const content = replaceOldestImages(message.content, remaining, policy.placeholder)
		return content === message.content ? message : { ...message, content }
	})
}
