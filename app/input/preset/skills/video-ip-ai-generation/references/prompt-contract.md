# Prompt contract

Before writing either prompt, load the workspace-root policy `config/contracts/video-generation-policy.v1.json` (`baishang-text-free-master`). This reference does not restate or override that policy. Write only the base video prompt; `compile_text_free_prompt.py` appends the fixed policy tail. A human or model must not imitate, paste, reorder, or rewrite that tail.

## Scene reference prompt

Write these sections in order:

1. Topic, location, time, weather and factual constraints.
2. Original environment only: no named person, face, silhouette or body part.
3. Foreground occluder, middle activity lane and deep background.
4. Materials, wear, reflections, particles and one coherent light direction.
5. Space that supports tracking, lateral movement, push-in and pull-out shots.
6. Prohibitions: poster, stage flat, copied movie/news composition, watermark, QR code and unnecessary text.

The scene image anchors space and material only. It must not become a frozen final background.

## Video prompt

Write these sections in order:

1. Run/version identity and immutable dialogue.
2. Role binding: person, companion, scene and optional authorized voice.
3. Camera plan, one camera move per beat.
4. Visible movement through space and foreground parallax.
5. Ground contact, moving shadows and coherent reflections.
6. At least two environmental motions in every beat.
7. Physical interaction with props and between characters.
8. Dialogue and lip sync; leave policy markers to the deterministic compiler.
9. Stable final half-second suitable for a cover frame.
10. Negative constraints and content-safety constraints.

Avoid internal asset identifiers in prose. Do not make false official claims from old prompt manuals. Treat the historical 2600–3800 Chinese-character range and motion-difference threshold as pipeline observations, not provider guarantees; use them as warnings and QC evidence rather than universal API rules.

## Version rule

Prompt correction and bounded scene-image regeneration before the first video submission remain V1. Once a paid video task succeeds, any new video submission is V2/V3 and requires new explicit authorization.
