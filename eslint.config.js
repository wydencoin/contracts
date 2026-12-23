import { neostandard, defaultFileIgnores, resolveIgnoresFromGitignore } from 'neostandard'

export default neostandard({
  noJsx: true,
  ignores: [...defaultFileIgnores, ...resolveIgnoresFromGitignore()]
})
