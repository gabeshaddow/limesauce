// App-wide cap on preview videos playing at once. Each grid card asks for a slot when it
// wants to play; when all slots are taken, the card that asked longest ago is told to stop
// (it keeps its poster or current frame). The newest request wins because it is the card
// the user just scrolled to or pointed at.
export const MAX_PLAYING = 3

export type PlaySlots = {
  acquire: (onRevoke: () => void) => () => void
  playing: () => number
}

export function createPlaySlots(max = MAX_PLAYING): PlaySlots {
  const holders: { onRevoke: () => void }[] = []
  return {
    acquire(onRevoke) {
      const holder = { onRevoke }
      holders.push(holder)
      while (holders.length > max) {
        const oldest = holders.shift()!
        oldest.onRevoke()
      }
      return () => {
        const i = holders.indexOf(holder)
        if (i >= 0) holders.splice(i, 1)
      }
    },
    playing: () => holders.length,
  }
}

export const playSlots = createPlaySlots()
