// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/IBaritoneChatControl.java

import { randomUUID } from 'node:crypto'

/**
 * Permanent prefix that forces a command to run regardless of the current prefix setting.
 */
export const FORCE_COMMAND_PREFIX = `<<${randomUUID()}>>`
