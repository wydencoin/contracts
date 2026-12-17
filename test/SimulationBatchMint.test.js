import assert from 'node:assert/strict'
import { before, beforeEach, describe, it } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import hre from 'hardhat'
import { keccak256, stringToHex, toBytes } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

function getStudentWallet (matricula) {
  const hash = keccak256(toBytes(matricula))
  return privateKeyToAccount(hash).address
}

describe('Simulação Quinzenal de Emissão em Lote (mintRewardBatch)', function () {
  let wc, minter, publicClient
  let simulacao

  before(() => {
    const fixturePath = path.join(import.meta.dirname, 'fixtures', 'simulacao_recompensas.json')
    simulacao = JSON.parse(fs.readFileSync(fixturePath, 'utf8'))
  })

  beforeEach(async () => {
    const { viem } = await hre.network.getOrCreate()
    publicClient = await viem.getPublicClient()
    ;[, minter] = await viem.getWalletClients()
    wc = await viem.deployContract('WydenCoin')
    await wc.write.grantRole([await wc.read.MINTER_ROLE(), minter.account.address])
  })

  it('processa com sucesso lote quinzenal com 213 emissões para 66 alunos', async () => {
    const alunosArr = []
    const valoresArr = []
    const motivosArr = []
    const expectedBalances = new Map()

    for (const aluno of simulacao.alunos) {
      const studentAddr = getStudentWallet(aluno.matricula)
      expectedBalances.set(studentAddr, BigInt(aluno.total_wc))

      for (const item of aluno.itens) {
        alunosArr.push(studentAddr)
        valoresArr.push(BigInt(item.valor))
        motivosArr.push(stringToHex(item.motivo, { size: 32 }))
      }
    }

    assert.equal(alunosArr.length, simulacao.total_emissoes)

    // Executa a transação atômica em lote
    const hash = await wc.write.mintRewardBatch([alunosArr, valoresArr, motivosArr], {
      account: minter.account
    })
    const receipt = await publicClient.waitForTransactionReceipt({ hash })

    // Valida consumo de gas razoavel para 213 emissoes com registro de lotes por carteira (< 8.000.000)
    assert.ok(receipt.gasUsed < 8000000n)

    // Valida saldo de todos os 66 alunos
    for (const [studentAddr, expectedBalance] of expectedBalances.entries()) {
      const balance = await wc.read.balanceOf([studentAddr])
      assert.equal(balance, expectedBalance)
    }

    // Valida totalSupply total distribuído
    assert.equal(await wc.read.totalSupply(), BigInt(simulacao.total_wc_distribuido))
  })
})
