package baritone.tools;

import java.io.BufferedWriter;
import java.io.FileWriter;
import java.lang.reflect.Method;
import java.util.List;

/**
 * Dumps vanilla 1.21.4 block outline and collision shapes for every BlockState id.
 *
 * <p>Usage: {@code java -cp <classes>:<server-jar>:<libraries-jars> baritone.tools.BlockOutlineShapesDump <out.tsv>}
 *
 * <p>The server jar is obfuscated (1.21.4, Mojang mappings). Class/method names used here were
 * identified against the 1.21.4 jar with CFR and javap:
 * <ul>
 *   <li>{@code ab#a()} — SharedConstants.tryDetectVersion</li>
 *   <li>{@code akx#a()} — Bootstrap.bootStrap</li>
 *   <li>{@code djn#q} — Block.BLOCK_STATE_REGISTRY ({@code jx<dwy>}; {@code d()} size, {@code a(int)} state)</li>
 *   <li>{@code dwx$a#a(dfo, ji, fbg)} — BlockStateBase#getShape (ClipContext.Block.OUTLINE)</li>
 *   <li>{@code dwx$a#b(dfo, ji, fbg)} — BlockStateBase#getCollisionShape (ClipContext.Block.COLLIDER)</li>
 *   <li>{@code dfy#a} — EmptyBlockGetter (returns air for every position)</li>
 *   <li>{@code ji#c} — BlockPos.ZERO</li>
 *   <li>{@code fbg#a()} — CollisionContext.empty()</li>
 *   <li>{@code fbv#e()} — VoxelShape#toAabbs(); {@code faw.a..f} — AABB min/max coordinates</li>
 * </ul>
 *
 * <p>Output is TSV: {@code id<TAB>outlineBoxes<TAB>collisionBoxes}, boxes separated by ';' and
 * coordinates by ',' in [x1,y1,z1,x2,y2,z2] order.
 */
public final class BlockOutlineShapesDump {
  private BlockOutlineShapesDump () {}

  private static String formatBoxes (Object shape, Method toBoxes, Class<?> faw) throws Exception {
    List<?> boxes = (List<?>) toBoxes.invoke(shape);
    StringBuilder out = new StringBuilder();
    for (int i = 0; i < boxes.size(); i++) {
      if (i > 0) out.append(';');
      Object box = boxes.get(i);
      String[] fields = {"a", "b", "c", "d", "e", "f"};
      for (int f = 0; f < fields.length; f++) {
        if (f > 0) out.append(',');
        double value = faw.getField(fields[f]).getDouble(box);
        if (value == 0.0) value = 0.0; // normalize -0.0
        out.append(Double.toString(value));
      }
    }
    return out.toString();
  }

  public static void main (String[] args) throws Exception {
    if (args.length != 1) {
      throw new IllegalArgumentException("usage: BlockOutlineShapesDump <out.tsv>");
    }
    Class<?> sharedConstants = Class.forName("ab");
    sharedConstants.getMethod("a").invoke(null);
    Class<?> bootstrap = Class.forName("akx");
    bootstrap.getMethod("a").invoke(null);

    Class<?> blockClass = Class.forName("djn");
    Object blockStateRegistry = blockClass.getField("q").get(null);
    int stateCount = (Integer) blockStateRegistry.getClass().getMethod("d").invoke(blockStateRegistry);
    Method getState = blockStateRegistry.getClass().getMethod("a", int.class);

    Class<?> blockGetter = Class.forName("dfo");
    Class<?> blockPos = Class.forName("ji");
    Class<?> collisionContext = Class.forName("fbg");
    Object emptyGetter = Class.forName("dfy").getField("a").get(null);
    Object origin = blockPos.getField("c").get(null);
    Object emptyContext = collisionContext.getMethod("a").invoke(null);

    Class<?> blockStateBase = null;
    for (Class<?> candidate : Class.forName("dwx").getDeclaredClasses()) {
      if (candidate.getName().equals("dwx$a")) {
        blockStateBase = candidate;
        break;
      }
    }
    if (blockStateBase == null) {
      throw new IllegalStateException("dwx$a (BlockStateBase) not found");
    }
    Method getShape = blockStateBase.getMethod("a", blockGetter, blockPos, collisionContext);
    Method getCollisionShape = blockStateBase.getMethod("b", blockGetter, blockPos, collisionContext);
    Method toBoxes = Class.forName("fbv").getMethod("e");
    Class<?> aabb = Class.forName("faw");

    try (BufferedWriter writer = new BufferedWriter(new FileWriter(args[0]))) {
      for (int id = 0; id < stateCount; id++) {
        Object state = getState.invoke(blockStateRegistry, id);
        if (state == null) {
          writer.write(id + "\t\t\n");
          continue;
        }
        String outline = formatBoxes(getShape.invoke(state, emptyGetter, origin, emptyContext), toBoxes, aabb);
        String collision = formatBoxes(getCollisionShape.invoke(state, emptyGetter, origin, emptyContext), toBoxes, aabb);
        writer.write(id + "\t" + outline + "\t" + collision + "\n");
      }
    }
  }
}
