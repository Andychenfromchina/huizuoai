#!/usr/bin/env python3
"""Compose a v3 map with insertions expressed as UTF-16 offsets.

Inserted text is explicitly unmapped. Original segments and the effective
mapping at each resumed suffix retain their original source coordinates.
"""
import bisect
import json
import sys

ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
DIGITS = {char: index for index, char in enumerate(ALPHABET)}

def utf16_length(text):
    return len(text.encode("utf-16-le")) // 2

def coordinates(text):
    starts, lengths, boundaries = [0], [], {0}
    offset = 0
    for char in text:
        offset += utf16_length(char)
        boundaries.add(offset)
        if char == "\n":
            lengths.append(offset - starts[-1] - 1)
            starts.append(offset)
    lengths.append(offset - starts[-1])
    return starts, lengths, boundaries

def decode(mappings, lengths, sources, names):
    result, source, original_line, original_column, name = [], 0, 0, 0, 0
    for line, encoded in enumerate(mappings.split(";")):
        column, segments = 0, []
        for token in encoded.split(",") if encoded else []:
            values, value, shift = [], 0, 0
            for char in token:
                if char not in DIGITS:
                    raise ValueError("Invalid source map VLQ")
                digit = DIGITS[char]
                value |= (digit & 31) << shift
                if digit & 32:
                    shift += 5
                    if shift > 30:
                        raise ValueError("Source map VLQ overflow")
                else:
                    values.append(-(value >> 1) if value & 1 else value >> 1)
                    value, shift = 0, 0
            if shift or len(values) not in (1, 4, 5):
                raise ValueError("Invalid source map segment")
            column += values[0]
            if line >= len(lengths) or not 0 <= column <= lengths[line] or (segments and column <= segments[-1][0]):
                raise ValueError("Generated source map coordinate out of bounds or order")
            segment = [column]
            if len(values) > 1:
                source += values[1]
                original_line += values[2]
                original_column += values[3]
                if not 0 <= source < len(sources) or original_line < 0 or original_column < 0:
                    raise ValueError("Original source map coordinate out of bounds")
                segment += [source, original_line, original_column]
                if len(values) == 5:
                    name += values[4]
                    if not 0 <= name < len(names):
                        raise ValueError("Source map name out of bounds")
                    segment.append(name)
            segments.append(segment)
        result.append(segments)
    return result

def vlq(number):
    value = (-number << 1 | 1) if number < 0 else number << 1
    output = ""
    while True:
        digit, value = value & 31, value >> 5
        output += ALPHABET[digit | (32 if value else 0)]
        if not value:
            return output

def encode(lines):
    output, source, original_line, original_column, name = [], 0, 0, 0, 0
    for line in lines:
        column, tokens = 0, []
        for segment in line:
            values = [segment[0] - column]
            column = segment[0]
            if len(segment) > 1:
                values += [segment[1] - source, segment[2] - original_line, segment[3] - original_column]
                source, original_line, original_column = segment[1:4]
                if len(segment) == 5:
                    values.append(segment[4] - name)
                    name = segment[4]
            tokens.append("".join(vlq(value) for value in values))
        output.append(",".join(tokens))
    return ";".join(output)

def compose(source, map, insertions, file):
    mapping = json.loads(map)
    if (not isinstance(source, str) or not isinstance(mapping, dict)
            or mapping.get("version") != 3 or "sections" in mapping
            or mapping.get("file") != file or not isinstance(mapping.get("mappings"), str)
            or not mapping["mappings"] or not isinstance(mapping.get("sources"), list)
            or not mapping["sources"] or not all(isinstance(s, str) and s for s in mapping["sources"])
            or not isinstance(mapping.get("names"), list) or not all(isinstance(n, str) for n in mapping["names"])
            or source.count("//# sourceMappingURL=" + file + ".map") != 1):
        raise ValueError("Source map identity or format mismatch")
    starts, lengths, boundaries = coordinates(source)
    decoded = decode(mapping["mappings"], lengths, mapping["sources"], mapping["names"])
    edits = sorted(insertions, key=lambda row: row["at"])
    previous = -1
    for edit in edits:
        at, text = edit["at"], edit["text"]
        if type(at) is not int or at not in boundaries or at <= previous or not isinstance(text, str) or not text:
            raise ValueError("Invalid insertion or split UTF-16 surrogate")
        previous = at
    raw = source.encode("utf-16-le")
    for edit in reversed(edits):
        at = edit["at"] * 2
        raw = raw[:at] + edit["text"].encode("utf-16-le") + raw[at:]
    final = raw.decode("utf-16-le")
    new_starts, new_lengths, _ = coordinates(final)
    lines = [{} for _ in new_starts]
    def put(offset, original):
        line = bisect.bisect_right(new_starts, offset) - 1
        column = offset - new_starts[line]
        lines[line][column] = [column] + original
    for line, segments in enumerate(decoded):
        for segment in segments:
            offset = starts[line] + segment[0]
            shifted = offset + sum(utf16_length(e["text"]) for e in edits if e["at"] <= offset)
            put(shifted, segment[1:])
    added = 0
    for edit in edits:
        at = edit["at"]
        line = bisect.bisect_right(starts, at) - 1
        column = at - starts[line]
        active = next((s[1:] for s in reversed(decoded[line] if line < len(decoded) else []) if s[0] <= column), [])
        start, end = at + added, at + added + utf16_length(edit["text"])
        put(start, [])
        for line_start in new_starts:
            if start < line_start < end:
                put(line_start, [])
        # Restore the mapping for the untouched same-line suffix as well as
        # exact existing segments at the insertion boundary.
        put(end, active)
        added += utf16_length(edit["text"])
    mapping["mappings"] = encode([sorted(line.values(), key=lambda s: s[0]) for line in lines])
    decode(mapping["mappings"], new_lengths, mapping["sources"], mapping["names"])
    return mapping

if __name__ == "__main__":
    print(json.dumps(compose(**json.load(sys.stdin)), ensure_ascii=False, separators=(",", ":")))

