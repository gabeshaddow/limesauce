// Takes the place of the package "rvfc-polyfill" that JASSUB (live captions) asks for. See vite.config.ts.
// That package adds video.requestVideoFrameCallback to browsers without it. Electron has it built in, and the package is
// under the GPL-3.0, which does not go together with LimeSauce's own licence. So nothing of it is built in.
export {}
