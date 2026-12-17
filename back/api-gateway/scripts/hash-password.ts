/**
 * Gera o ADMIN_PASSWORD_HASH para o .env sem mostrar a senha na tela.
 * Uso: npm run hash-password
 */
import { hashPassword } from '../src/auth/password.js'

async function readHidden(prompt: string): Promise<string> {
  process.stderr.write(prompt)
  const stdin = process.stdin
  if (!stdin.isTTY) {
    // entrada redirecionada (ex.: echo senha | npm run hash-password)
    let data = ''
    for await (const chunk of stdin) data += chunk
    return data.replace(/\r?\n$/, '')
  }
  stdin.setRawMode(true)
  stdin.resume()
  stdin.setEncoding('utf8')
  return new Promise((resolve) => {
    let value = ''
    const onData = (ch: string) => {
      if (ch === '\r' || ch === '\n') {
        stdin.setRawMode(false)
        stdin.pause()
        stdin.off('data', onData)
        process.stderr.write("\n")
        resolve(value)
      } else if (ch === '\u0003') {
        process.exit(1) // Ctrl+C
      } else if (ch === '\u007f') {
        value = value.slice(0, -1)
      } else {
        value += ch
      }
    }
    stdin.on('data', onData)
  })
}

const password = await readHidden('Senha do painel: ')
if (password.length < 8) {
  console.error('A senha precisa ter pelo menos 8 caracteres.')
  process.exit(1)
}
if (process.stdin.isTTY) {
  const again = await readHidden('Repita a senha: ')
  if (again !== password) {
    console.error('As senhas não conferem.')
    process.exit(1)
  }
}
console.log(`\nColoque no .env do api-gateway:\nADMIN_PASSWORD_HASH=${await hashPassword(password)}`)
