import { AUDIO_SPEAKER } from './audioUpload'

/**
 * A room heard on one microphone: nobody on a call, so everyone is on the mic's track. Its voices can be told apart
 * like the other side of a call (main/voices), and then a mic line carries a name: "Speaker 2". Until then, and on every call, a mic line is the person's own and reads "You".
 *
 * A mic line's speaker: 'me' as recorded (or nothing), or the name of another voice in the room. No words here are
 * shown to anyone, so the speech engine can load this file too.
 */

type Line = { track: string; speaker?: string | null }

/** a mic line nobody has put a name on: as recorded */
export const micBlank = (speaker: string | null | undefined): boolean => speaker == null || speaker === 'me'

/** The name on a mic line whose voice was told apart from the person's own; null for their own lines and the other side's */
export const micVoice = (l: Line): string | null =>
  l.track === 'me' && !micBlank(l.speaker) && l.speaker !== AUDIO_SPEAKER ? l.speaker! : null

/** the person's own line: on the mic, and not another voice in the room */
export const isMine = (l: Line): boolean => l.track === 'me' && micVoice(l) === null

/** under this share of the words from the computer's sound, nobody was on a call: a room heard on the mic (a standup had 1%) */
const ONE_MIC_SHARE = 0.1
/** written without spaces (Chinese) counts characters; a line of translated text is not one word */
const sizeOf = (s: string) => s.replace(/\s+/g, '').length

/**
 * Nothing (or next to nothing) came from the computer's sound: everyone was in the room, on the microphone.
 * A tiny leak from the speakers is allowed (one line, or a few beside many mic lines), but a track with lines of its
 * own beside a muted mic is computer sound (a talk show played on the Mac), not a room.
 */
export function inRoom(segments: Array<{ track: string; text: string }>): boolean {
  let me = 0, them = 0, mine = 0, theirs = 0
  for (const s of segments) {
    const n = sizeOf(s.text)
    if (s.track === 'me') { me += n; if (n) mine++ }
    else { them += n; if (n) theirs++ }
  }
  const total = me + them
  return me > 0 && total > 0 && them < total * ONE_MIC_SHARE && (theirs <= 1 || theirs < (mine + theirs) * ONE_MIC_SHARE)
}
