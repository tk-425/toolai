import {Command} from '@oclif/core'
import {
  DEFAULT_PLATFORM_CONFIG,
  readToolaiConfig,
  getToolaiConfigPath,
  toolaiConfigExists,
  type ToolaiPlatformConfig,
  writeToolaiConfig
} from '../lib/config/toolai-config.js'
import {promptForCustomPlatformLabel, promptForRequiredValue} from '../lib/config/platform-prompts.js'
import {promptConfirm, promptInput} from '../lib/centralize/prompts.js'
import {getCancelMessage, PromptCancelled} from '../lib/link/prompts.js'
import {formatExitOutput, formatSuccess, formatWarning} from '../lib/link/theme.js'

export default class Init extends Command {
  static override description = 'Initialize toolai path configuration'

  async run(): Promise<void> {
    try {
      const configPath = getToolaiConfigPath()
      const alreadyInitialized = await toolaiConfigExists()
      const existingConfig = alreadyInitialized ? await readToolaiConfig(configPath) : null

      if (alreadyInitialized) {
        this.log(formatWarning(`toolai is already initialized at ${configPath}`))
        const shouldUpdate = await promptConfirm('Would you like to update the configuration?', false)
        if (!shouldUpdate) {
          this.log(formatExitOutput({afterAnsweredPrompt: true}))
          return
        }
      }

      const skillsRoot = (await promptInput('What is the central skills location?', existingConfig?.skillsRoot)).trim()
      const agentsRoot = (await promptInput('What is the central agents location?', existingConfig?.agentsRoot)).trim()
      const enteredCentralizeRepoRoot = (await promptInput(
        'What is the bundled source repo location?',
        existingConfig?.centralizeRepoRoots[0] ?? existingConfig?.centralizeRepoRoot
      )).trim()
      const centralizeRepoRoots = existingConfig?.centralizeRepoRoots.length
        ? [...existingConfig.centralizeRepoRoots]
        : [enteredCentralizeRepoRoot]
      if (existingConfig?.centralizeRepoRoots.length) {
        let shouldAppendRoot = await promptConfirm('Would you like to add another bundled source repo?', false)
        while (shouldAppendRoot) {
          const additionalRoot = (await promptInput('What is the additional bundled source repo location?', '')).trim()
          if (additionalRoot) centralizeRepoRoots.push(additionalRoot)
          shouldAppendRoot = await promptConfirm('Would you like to add another bundled source repo?', false)
        }
      }
      const basePlatforms = existingConfig?.platforms.length ? existingConfig.platforms : DEFAULT_PLATFORM_CONFIG
      const customPlatforms: ToolaiPlatformConfig[] = []

      let shouldAddCustomPlatform = await promptConfirm('Would you like to add a custom platform?', false)
      while (shouldAddCustomPlatform) {
        const label = await promptForCustomPlatformLabel(
          promptInput,
          promptConfirm,
          this.log.bind(this),
          customPlatforms
        )
        const base = await promptForRequiredValue(
          promptInput,
          this.log.bind(this),
          'What is the platform base path?',
          'Platform base path cannot be empty.'
        )
        customPlatforms.push({label, base})
        shouldAddCustomPlatform = await promptConfirm('Would you like to add another custom platform?', false)
      }

      await writeToolaiConfig({
        skillsRoot,
        agentsRoot,
        centralizeRepoRoots,
        centralizeRepoRoot: centralizeRepoRoots[0] ?? '',
        platforms: [...basePlatforms, ...customPlatforms]
      }, configPath)
      this.log(formatSuccess(`Initialized toolai config at ${configPath}`))
    } catch (error) {
      if (error instanceof PromptCancelled) {
        this.log(getCancelMessage())
        return
      }

      throw error
    }
  }
}
