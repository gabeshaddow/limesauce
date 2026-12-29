/** The model the box starts on: the usual one when it is ready, else the first that is, else the one on this PC. */
export const startOn = (usual: string, list: { id: string; status: string }[] | null) => {
  const on = (p?: { status: string }) => p?.status === 'online' || p?.status === 'ok'
  return !list?.length || on(list.find(p => p.id === usual)) ? usual : (list.find(on) || list[0]).id
}
