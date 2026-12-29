// Shapes the parts of the page hand to each other. No code.
import type { RunFacts, RunRow } from "../core/runRows";

/** A tile that stands in front until its run has an id. */
export interface PendingTile { id: string; facts: RunFacts }
/** Real size of a picture, once the browser has measured it. */
export interface MediaSize { width: number; height: number }
/** What the viewer hands over when "Make the change" is pressed. `row` is the picture on show. */
export interface ChangeStart { row: RunRow; words: string; size?: MediaSize }
/** A change that is made again. `look`: name of the photo look it was. `from`: the original's own file, only when that
 *  picture is not in the grid any more; the change then starts from that file and not from the picture on show. */
export interface ChangeAgain { look?: string; from?: { id: string; url: string } }
/** The Change box as the viewer should open it. `rowId`: the row it is for. `seq` goes up by one for each opening. */
export interface ChangeOpen extends ChangeAgain { rowId: string; seq: number; words: string }
/** A download of several files on its way. */
export interface SaveProgress { done: number; total: number }
