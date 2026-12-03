/*---------------------------------------------------------------------------------------------
 *  Registers editor-window settings. `workbench.editor.dragToOpenWindow` mirrors
 *  VSCode: dragging an editor tab out of every workbench window opens it in a
 *  new auxiliary window (and closes the source tab).
 *  `workbench.editor.revealIfOpen` mirrors VSCode too: an already-open editor is
 *  revealed instead of duplicated in the open-target group.
 *--------------------------------------------------------------------------------------------*/

import {
  ConfigurationRegistry,
  Disposable,
  type IWorkbenchContribution,
  localize,
} from '@universe-editor/platform'
import { REVEAL_IF_OPEN_SETTING } from '../services/editor/editorSettings.js'

export class EditorWindowConfigurationContribution
  extends Disposable
  implements IWorkbenchContribution
{
  constructor() {
    super()
    this._register(
      ConfigurationRegistry.registerConfiguration({
        id: 'workbench.editor',
        title: localize('settings.workbench.editor', 'Editor'),
        properties: {
          'workbench.editor.dragToOpenWindow': {
            type: 'boolean',
            default: true,
            description: localize(
              'settings.workbench.editor.dragToOpenWindow',
              'Controls whether dragging an editor tab outside of every editor window opens it in a new window.',
            ),
          },
          [REVEAL_IF_OPEN_SETTING]: {
            type: 'boolean',
            default: false,
            description: localize(
              'settings.workbench.editor.revealIfOpen',
              'Controls whether an editor is revealed in any of the open editor groups if it is already opened. If disabled, an editor will prefer to open in the currently active editor group. If enabled, an already opened editor will be revealed instead of opened again in the currently active editor group. Note that there are some cases where this setting is ignored, such as when forcing an editor to open in a specific group or to the side of the currently active group.',
            ),
          },
        },
      }),
    )
  }
}
