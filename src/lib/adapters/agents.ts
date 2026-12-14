import {getAgentTargets, type PlatformTargetEntry} from '../config/platform-targets.js'
import {getConfiguredAgentsRoot} from '../config/toolai-config.js'
import {ensureSymlink, removeSymlinkOnly} from '../fs/symlinks.js'
import path from 'node:path'
import {resolvePath, safeReaddir, pathIsSymlink} from '../fs/path-helpers.js'
import {getLinkMarker, targetVisible} from './helpers.js'
import type {DiscoveredItem, Operation, Scope, TargetEntry} from '../link/types.js'

export function toAgentName(filename: string): string {
  return filename.replace(/\.md$/, '')
}

function getAgentLinks(target: PlatformTargetEntry, items: string[]): Array<{item: string; destination: string}> {
  const root = resolvePath(target.resolvedPath)
  if (target.agentFile) {
    return items.length === 1 && `${items[0]}.md` === target.agentFile
      ? [{item: items[0], destination: root}]
      : []
  }
  return items.map(item => ({item, destination: path.join(root, `${item}.md`)}))
}

async function countLinked(links: ReturnType<typeof getAgentLinks>): Promise<number> {
  return (await Promise.all(links.map(link => pathIsSymlink(link.destination)))).filter(Boolean).length
}

async function readAgentNames() {
  const root = resolvePath(await getConfiguredAgentsRoot())
  const dirents = await safeReaddir(root)
  const names: string[] = []

  for (const dirent of dirents) {
    if (dirent.name.startsWith('.') || !dirent.name.endsWith('.md')) continue
    names.push(dirent.name.replace(/\.md$/, ''))
  }

  return names
}

export function createAgentsAdapter(log: (line: string) => void) {
  return {
    async discoverItems(scope: Scope, operation: Operation): Promise<DiscoveredItem[]> {
      log(`discover agents ${scope} ${operation}`)
      const targetEntries = await getAgentTargets(scope)

      const agentNames = await readAgentNames()
      const entries: DiscoveredItem[] = []

      for (const name of agentNames) {
        const links = targetEntries.flatMap(target => getAgentLinks(target, [name]))
        const linkedCount = await countLinked(links)
        if (operation === 'remove' && linkedCount === 0) continue
        entries.push({
          name,
          marker: getLinkMarker(linkedCount, links.length)
        })
      }

      entries.sort((a, b) => a.name.localeCompare(b.name))
      return entries
    },

    async discoverTargets(scope: Scope, operation: Operation, selectedItems: string[]): Promise<TargetEntry[]> {
      log(`discover agent targets ${scope} ${operation}`)
      const entries = await getAgentTargets(scope)
      const result: TargetEntry[] = []
      for (const entry of entries) {
        const links = getAgentLinks(entry, selectedItems)
        if (entry.agentFile && links.length === 0) continue
        const linkedCount = await countLinked(links)
        if (!targetVisible(operation, linkedCount)) continue
        result.push({
          name: entry.label,
          path: entry.path,
          marker: getLinkMarker(linkedCount, links.length),
          detail: links.length ? `linked ${linkedCount}/${links.length}` : undefined
        })
      }
      return result
    },

    async apply(scope: Scope, operation: Operation, selectedItems: string[], selectedTargets: string[]): Promise<string[]> {
      log(`apply agent changes ${scope} ${operation}`)
      const targetsByName = new Map((await getAgentTargets(scope)).map(entry => [entry.label, entry]))
      const lines: string[] = []
      for (const targetName of selectedTargets) {
        const target = targetsByName.get(targetName)
        if (!target) continue
        for (const {item, destination} of getAgentLinks(target, selectedItems)) {
          const source = path.join(resolvePath(await getConfiguredAgentsRoot()), `${item}.md`)
          if (operation === 'add') {
            try {
              const result = await ensureSymlink(source, destination)
              lines.push(`[${targetName}] ${item}: ${result}`)
            } catch (error) {
              lines.push(
                `[${targetName}] ${item}: ${'message' in (error as Error) ? (error as Error).message : 'failed'}`
              )
            }
          } else {
            const removed = await removeSymlinkOnly(destination)
            lines.push(`[${targetName}] ${item}: ${removed ? 'removed' : 'not found or not a symlink'}`)
          }
        }
      }

      return lines
    }
  }
}
