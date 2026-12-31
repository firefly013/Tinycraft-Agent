// Ported from Baritone (LGPL-3.0): src/api/java/baritone/api/command/helpers/Paginator.java

import type { IArgConsumer } from '../argument/IArgConsumer'
import { ArgType } from '../argparser/ArgType'
import { ChatFormatting } from '../ChatFormatting'
import { CommandInvalidTypeException } from '../exception/CommandInvalidTypeException'

export type PaginatorLog = (message: string, color?: ChatFormatting) => void

export class Paginator<E> {
  readonly entries: E[]
  pageSize = 8
  page = 1

  constructor (entries: E[]) {
    this.entries = entries
  }

  setPageSize (pageSize: number): this {
    this.pageSize = pageSize
    return this
  }

  getMaxPage (): number {
    // Java integer division truncates toward zero; keep that for the empty-entries case.
    return Math.trunc((this.entries.length - 1) / this.pageSize) + 1
  }

  validPage (page: number): boolean {
    return page > 0 && page <= this.getMaxPage()
  }

  skipPages (pages: number): this {
    this.page += pages
    return this
  }

  display (transform: (entry: E) => string, commandPrefix: string | null, log: PaginatorLog): void {
    const offset = (this.page - 1) * this.pageSize
    for (let i = offset; i < offset + this.pageSize; i++) {
      if (i < this.entries.length) {
        log(transform(this.entries[i]!))
      } else {
        log('--', ChatFormatting.DARK_GRAY)
      }
    }
    // Clickable hover/click events have no headless equivalent; keep the visible pager text.
    // In headless logging the disabled/enabled arrow colors collapse into one gray line.
    log(`<< | >> ${this.page}/${this.getMaxPage()}`, ChatFormatting.GRAY)
  }

  static paginate<T> (
    consumer: IArgConsumer,
    entries: Paginator<T> | T[],
    pre: (() => void) | null,
    transform: (entry: T) => string,
    commandPrefix: string | null,
    log: PaginatorLog
  ): void {
    const pagi = entries instanceof Paginator ? entries : new Paginator(entries)
    let page = 1
    consumer.requireMax(1)
    if (consumer.hasAny()) {
      page = consumer.getAs(ArgType.Integer)
      if (!pagi.validPage(page)) {
        throw new CommandInvalidTypeException(
          consumer.consumed(),
          `a valid page (1-${pagi.getMaxPage()})`,
          consumer.consumed().getValue()
        )
      }
    }
    pagi.skipPages(page - pagi.page)
    if (pre !== null) {
      pre()
    }
    pagi.display(transform, commandPrefix, log)
  }
}
