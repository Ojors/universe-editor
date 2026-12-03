import type { IConfigurationService } from '@universe-editor/platform'

export const REVEAL_IF_OPEN_SETTING = 'workbench.editor.revealIfOpen'

export function revealIfOpenEnabled(configuration?: Pick<IConfigurationService, 'get'>): boolean {
  return configuration?.get<boolean>(REVEAL_IF_OPEN_SETTING) === true
}
