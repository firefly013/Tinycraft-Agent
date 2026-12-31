// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/datatypes/ForBlockOptionalMeta.java

import type { IDatatypeContext } from '../../api/command/datatypes/IDatatypeContext'
import type { IDatatypeFor } from '../../api/command/datatypes/IDatatypeFor'
import { TabCompleteHelper } from '../../api/command/helpers/TabCompleteHelper'
import { BlockOptionalMeta } from '../../api/utils/BlockOptionalMeta'
import { getRegistryBlock, type BlockStatePropertyDef } from '../../utils/BlockRegistry'
import { BlockById } from './BlockById'

/**
 * Matches (domain:)?name([(property=value)*])? but the input can be truncated at any position.
 * domain and name are [a-z0-9_.-]+ and [a-z0-9/_.-]+ because that's what mc 1.13+ accepts.
 * property and value use the same format as domain.
 */
const PATTERN = /^(?:[a-z0-9_.-]+:)?(?:[a-z0-9/_.-]+(?:\[(?:(?:[a-z0-9_.-]+=[a-z0-9_.-]+,)*(?:[a-z0-9_.-]+(?:=(?:[a-z0-9_.-]+(?:\])?)?)?)?|\])?)?)?$/

/** Always returns exactly two strings; if the separator is not found the first is empty. */
function splitLast (string: string, chr: string): [string, string] {
  const index = string.lastIndexOf(chr)
  if (index === -1) {
    return ['', string]
  }
  return [string.substring(0, index), string.substring(index + 1)]
}

function getValues (property: BlockStatePropertyDef): string[] {
  if (property.type === 'bool') {
    return ['true', 'false']
  }
  if (property.values !== undefined) {
    return [...property.values]
  }
  return Array.from({ length: property.num_values }, (_, index) => String(index))
}

export class ForBlockOptionalMeta implements IDatatypeFor<BlockOptionalMeta> {
  static readonly INSTANCE = new ForBlockOptionalMeta()

  get (ctx: IDatatypeContext): BlockOptionalMeta {
    return new BlockOptionalMeta(ctx.getConsumer().getString())
  }

  tabComplete (ctx: IDatatypeContext): string[] {
    const consumer = ctx.getConsumer()
    const arg = consumer.peekString()

    if (!PATTERN.test(arg)) {
      // Invalid format; we can't complete this.
      consumer.getString()
      return []
    }

    if (arg.endsWith(']')) {
      // We are already done.
      consumer.getString()
      return []
    }

    if (!arg.includes('[')) {
      // no properties so we are completing the block id
      return consumer.tabCompleteDatatype(BlockById.INSTANCE)
    }

    consumer.getString()

    const [blockId, properties] = splitLast(arg, '[')
    let block: ReturnType<typeof getRegistryBlock>
    try {
      block = getRegistryBlock(blockId)
    } catch {
      // This block doesn't exist so there's no properties to complete.
      return []
    }
    const stateDefinitions = block.states ?? []

    const [leadingProperties, lastProperty] = splitLast(properties, ',')

    if (!lastProperty.includes('=')) {
      // The last property-value pair doesn't have a value yet so we are completing its name
      const usedProps = new Set(leadingProperties.split(',').map(pair => pair.split('=')[0] ?? ''))
      const prefix = arg.substring(0, arg.length - lastProperty.length)
      return new TabCompleteHelper()
        .append(stateDefinitions.map(property => property.name))
        .filter(property => !usedProps.has(property))
        .filterPrefix(lastProperty)
        .sortAlphabetically()
        .map(property => prefix + property)
        .stream()
    }

    const [lastName, lastValue] = splitLast(lastProperty, '=')
    // We are completing the value of a property
    const prefix = arg.substring(0, arg.length - lastValue.length)
    const property = stateDefinitions.find(definition => definition.name === lastName)
    if (property === undefined) {
      // The property does not exist so there's no values to complete
      return []
    }
    return new TabCompleteHelper()
      .append(getValues(property))
      .filterPrefix(lastValue)
      .sortAlphabetically()
      .map(value => prefix + value)
      .stream()
  }
}
