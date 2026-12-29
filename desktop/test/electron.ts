// A small stand-in for the part of Electron that the window program uses, so that src/main.ts itself can be tried without a window.
import { EventEmitter } from 'node:events'

export interface Box { message: string; detail: string; buttons: string[]; answer: (button: string) => void }
export const seen = { boxes: [] as Box[], windows: [] as BrowserWindow[], notices: [] as string[], awake: 0, exit: null as number | null, version: '1.0.0', data: '', program: '' }
/** Clears what was seen, and drops the listeners of the program that was started before. */
export function fresh(data: string, program: string) {
  Object.assign(seen, { boxes: [], windows: [], notices: [], awake: 0, exit: null, version: '1.0.0', data, program })
  app.removeAllListeners()
}

const event = () => ({ defaultPrevented: false, preventDefault() { this.defaultPrevented = true } })
class App extends EventEmitter {
  commandLine = { getSwitchValue: (name: string) => (name === 'user-data-dir' ? seen.data : '') }
  isPackaged = false
  getPath(name: string) { return name === 'userData' ? seen.data : `${seen.data}-${name}` }
  setPath() {}
  getName() { return 'Stand-in' }
  getVersion() { return seen.version }
  getAppPath() { return seen.program }
  setAppUserModelId() {}
  requestSingleInstanceLock() { return true }
  whenReady() { return Promise.resolve() }
  quit() { this.emit('before-quit', event()) }
  exit(code: number) { seen.exit ??= code }
}
export const app = new App()

const defaultSession = { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, flushStorageData() {} }
export const session = { defaultSession }
class Contents extends EventEmitter {
  session = defaultSession
  url = ''
  loads = 0
  readonly owner: BrowserWindow
  constructor(owner: BrowserWindow) { super(); this.owner = owner }
  getURL() { return this.url }
  setWindowOpenHandler() {}
  reload() { this.loads += 1 }
}
export class BrowserWindow extends EventEmitter {
  static getAllWindows() { return [...seen.windows] }
  static fromWebContents(contents: Contents) { return contents.owner }
  static getFocusedWindow() { return null }
  webContents = new Contents(this)
  #shown = false
  #gone = false
  constructor() {
    super()
    seen.windows.push(this)
    app.emit('web-contents-created', {}, this.webContents)
    app.emit('browser-window-created', {}, this)
    setImmediate(() => { if (!this.#gone) this.emit('ready-to-show') })
  }
  isDestroyed() { return this.#gone }
  /** Electron's own words when a window is used after its end. */
  #there() { if (this.#gone) throw new TypeError('Object has been destroyed') }
  isVisible() { this.#there(); return this.#shown }
  show() { this.#there(); this.#shown = true }
  hide() { this.#there(); this.#shown = false }
  focus() { this.#there() }
  isMinimized() { return false }
  isMaximized() { return false }
  getNormalBounds() { return { x: 0, y: 0, width: 1000, height: 800 } }
  async loadURL(url: string) { this.webContents.url = url; this.webContents.loads += 1 }
  close() { const e = event(); this.emit('close', e); if (!e.defaultPrevented) this.destroy() }
  destroy() { if (this.#gone) return; this.#gone = true; this.#shown = false; seen.windows.splice(seen.windows.indexOf(this), 1); this.emit('closed') }
}

export const dialog = {
  /** Stays open until the test answers it. */
  showMessageBox: (...all: unknown[]) => {
    const { message, detail = '', buttons = [] } = all.at(-1) as { message: string; detail?: string; buttons?: string[] }
    return new Promise<{ response: number }>((resolve) => {
      seen.boxes.push({ message, detail, buttons, answer: (button) => { if (!buttons.includes(button)) throw new Error(`"${message}" offers only: ${buttons.join(', ')}`); resolve({ response: buttons.indexOf(button) }) } })
    })
  },
  showErrorBox: (_title: string, message: string) => { seen.boxes.push({ message, detail: '', buttons: [], answer: () => {} }) },
}
export const Menu = { buildFromTemplate: (template: unknown) => template, setApplicationMenu() {} }
export const nativeImage = { createFromPath: () => ({ resize: () => ({}) }) }
export class Notification { readonly #body: string; constructor({ body }: { body: string }) { this.#body = body } show() { seen.notices.push(this.#body) } }
export class Tray extends EventEmitter { setToolTip() {} setContextMenu() {} destroy() {} }
export const powerMonitor = new EventEmitter()
export const powerSaveBlocker = { start: () => { seen.awake += 1; return 1 }, stop() { seen.awake -= 1 } }
export const screen = { getAllDisplays: () => [] }
export const shell = { openExternal: async () => {}, openPath: async () => '' }
