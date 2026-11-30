import { realtimeDirectives } from '../openai/instructions.js';
import { JARVIS_PERSONA } from '../jarvis/persona.js';

// Voice wording in the shared directives and its written form. A test checks
// each phrase still occurs in the directives, so rewording one there fails
// rather than leaking spoken wording into chat.
export const TEXT_WORDING = Object.freeze([
  ['without speaking first', 'without writing a preamble'],
  ['before speaking', 'before confirming'],
  ['may first say ONE sentence', 'may first write ONE sentence'],
  ["speak the result's say line", "write the result's say line"],
  ['on the voice card: speak a caveat', 'in the tool result: include a caveat'],
  ['as you talk', 'as you write'],
  ['you can read aloud', 'you can report'],
]);

// Shared-manual adaptation follows Darren Dignam's GEV COMMAND approach (#976).
// Keep our Radio handoff and annotation outcome policies from the shared manual.
// `options.overpass` matches the tools offered, as for voice. `options.jarvis`
// (the chat handlers pass JARVIS_ENABLED) puts Jarvis's character in place of
// the first two lines, who the assistant is and how replies reach the person;
// every other line, tools and policies included, stays as it is.
export function textInstructions(annotationGuidance, options) {
  const jarvis = Boolean(options?.jarvis);
  return realtimeDirectives(annotationGuidance, options)
    .flatMap((line, index) => {
      if (index === 0)
        return jarvis
          ? [JARVIS_PERSONA]
          : [
              'You are Mixantir, a concise text assistant for a Cesium geospatial app also called Mixantir.',
            ];
      if (index === 1)
        return jarvis
          ? []
          : [
              'Have a natural written conversation. This is text-only chat; no microphone or generated audio is used.',
            ];
      return [
        TEXT_WORDING.reduce(
          (text, [spoken, written]) => text.replace(spoken, written),
          line,
        ),
      ];
    })
    .join('\n');
}
