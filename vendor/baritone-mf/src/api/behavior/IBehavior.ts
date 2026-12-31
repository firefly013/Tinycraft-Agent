// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/behavior/IBehavior.java

import type { AbstractGameEventListener } from '../event/listener/AbstractGameEventListener'

// Java: public interface IBehavior extends AbstractGameEventListener {}
// In TS, an interface may extend the abstract class to inherit its shape.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface IBehavior extends AbstractGameEventListener {}
