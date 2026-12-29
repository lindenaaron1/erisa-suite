import { flipFuses, FuseV1Options, FuseVersion } from '@electron/fuses'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const { name, productName } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
const file = productName.replaceAll(' ', '-')
// The files are not signed with a bought certificate. To sign them later, only secrets are needed:
// Windows: WIN_CSC_LINK and WIN_CSC_KEY_PASSWORD. Mac: CSC_LINK, CSC_KEY_PASSWORD, and for Apple's check APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID.
const macCertificate = Boolean(process.env.CSC_LINK)

export default {
  appId: `io.github.lindenaaron1.${name}`,
  productName,
  copyright: 'Copyright (c) 2026 lindenaaron1',
  directories: { output: 'release', buildResources: 'build' },
  files: ['out/main.mjs', 'package.json', '!node_modules'],
  extraResources: [{ from: 'resources', to: '.' }],
  icon: 'build/icon.png',
  electronLanguages: ['en-US', 'en'],
  npmRebuild: false,
  win: { target: [{ target: 'nsis', arch: 'x64' }] },
  nsis: { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false, artifactName: `${file}-Setup.exe`, include: 'build/installer.nsh', differentialPackage: false, packElevateHelper: false, shortcutName: productName },
  mac: {
    target: ['dmg'], category: 'public.app-category.business', artifactName: `${file}-mac-\${arch}.dmg`,
    // Node.js 24, which runs the server, needs macOS 13.5. An older Mac says so itself instead of showing a window that never opens.
    minimumSystemVersion: '13.5',
    // The time-zone and text-search files of the database are data, not programs: signing each of them only takes time.
    signIgnore: ['/runtime/postgres/share/'],
    ...(macCertificate
      ? { hardenedRuntime: true, notarize: Boolean(process.env.APPLE_ID), entitlements: 'build/entitlements.plist', entitlementsInherit: 'build/entitlements.plist' }
      : { identity: '-', hardenedRuntime: false, gatekeeperAssess: false }),
  },
  dmg: { writeUpdateInfo: false },
  /** The window program can't be turned into a plain Node.js by a setting from outside, and a page opened from a file gets no special rights. */
  async afterPack({ appOutDir, electronPlatformName }) {
    const program = electronPlatformName === 'darwin' ? path.join(appOutDir, `${productName}.app`) : path.join(appOutDir, `${productName}.exe`)
    await flipFuses(program, { version: FuseVersion.V1, resetAdHocDarwinSignature: electronPlatformName === 'darwin', [FuseV1Options.RunAsNode]: false, [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false, [FuseV1Options.OnlyLoadAppFromAsar]: true, [FuseV1Options.GrantFileProtocolExtraPrivileges]: false })
  },
}
