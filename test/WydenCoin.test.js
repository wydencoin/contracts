import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import hre from 'hardhat'
import { hexToString, stringToHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'

const motivo = (s) => stringToHex(s, { size: 32 })
const UM_DIA = 86400n
const UM_ANO = 365n * UM_DIA

describe('WydenCoin', function () {
  let wc, viem, networkHelpers, publicClient
  let minter, director, pauser, rm, aluno1, aluno2, outro

  beforeEach(async () => {
    ;({ viem, networkHelpers } = await hre.network.getOrCreate())
    publicClient = await viem.getPublicClient()
    ;[, minter, director, pauser, rm, aluno1, aluno2, outro] = await viem.getWalletClients()
    wc = await viem.deployContract('WydenCoin')
    await wc.write.grantRole([await wc.read.MINTER_ROLE(), minter.account.address])
    await wc.write.grantRole([await wc.read.DIRECTOR_ROLE(), director.account.address])
    await wc.write.grantRole([await wc.read.PAUSER_ROLE(), pauser.account.address])
    await wc.write.setRedemptionManager([rm.account.address]) // RM simulado por uma conta comum
  })

  it('tem nome, símbolo, 0 casas decimais e prazo padrão de 365 dias', async () => {
    assert.equal(await wc.read.name(), 'WydenCoin')
    assert.equal(await wc.read.symbol(), 'WC')
    assert.equal(await wc.read.decimals(), 0)
    assert.equal(await wc.read.periodoExpiracao(), UM_ANO)
  })

  it('emite com motivo legível e registra o evento', async () => {
    await viem.assertions.emitWithArgs(
      wc.write.mintReward([aluno1.account.address, 20n, motivo('SIA_15D')], { account: minter.account }),
      wc,
      'RewardMinted',
      [aluno1.account.address, 20n, motivo('SIA_15D')]
    )
    assert.equal(await wc.read.balanceOf([aluno1.account.address]), 20n)
    assert.equal(hexToString(motivo('SIA_15D'), { size: 32 }), 'SIA_15D')
  })

  it('bloqueia emissão por quem não tem MINTER_ROLE', async () => {
    await viem.assertions.revertWithCustomError(
      wc.write.mintReward([aluno1.account.address, 20n, motivo('SIA_15D')], { account: outro.account }),
      wc,
      'AccessControlUnauthorizedAccount'
    )
  })

  it('emite em lote e recusa arrays de tamanhos diferentes', async () => {
    await wc.write.mintRewardBatch(
      [[aluno1.account.address, aluno2.account.address], [20n, 40n], [motivo('SIA_15D'), motivo('PRES_100')]],
      { account: minter.account }
    )
    assert.equal(await wc.read.balanceOf([aluno2.account.address]), 40n)
    await viem.assertions.revertWith(
      wc.write.mintRewardBatch([[aluno1.account.address], [20n, 40n], [motivo('X')]], { account: minter.account }),
      'WydenCoin: arrays devem ter o mesmo tamanho'
    )
  })

  it('bloqueia transferência direta entre alunos', async () => {
    await wc.write.mintReward([aluno1.account.address, 100n, motivo('SIM_FEZ')], { account: minter.account })
    await viem.assertions.revertWith(
      wc.write.transfer([aluno2.account.address, 10n], { account: aluno1.account }),
      'WydenCoin: transferencias diretas entre alunos estao bloqueadas'
    )
  })

  it('permite ao RedemptionManager puxar moedas com aprovação', async () => {
    await wc.write.mintReward([aluno1.account.address, 100n, motivo('SIM_FEZ')], { account: minter.account })
    await wc.write.approve([rm.account.address, 30n], { account: aluno1.account })
    await wc.write.transferFrom([aluno1.account.address, rm.account.address, 30n], { account: rm.account })
    assert.equal(await wc.read.balanceOf([rm.account.address]), 30n)
  })

  it('RedemptionManager NÃO move moedas sem aprovação', async () => {
    await wc.write.mintReward([aluno1.account.address, 100n, motivo('SIM_FEZ')], { account: minter.account })
    await viem.assertions.revertWithCustomError(
      wc.write.transferFrom([aluno1.account.address, rm.account.address, 30n], { account: rm.account }),
      wc,
      'ERC20InsufficientAllowance'
    )
  })

  // ---- Regras de Expiração por Lote e Governança do Diretor ----

  describe('Expiração por Lote e Controle do Diretor', function () {
    it('queima apenas os 60 WC recebidos há 1 ano, preservando os 440 WC recentes', async () => {
      await wc.write.mintReward([aluno1.account.address, 60n, motivo('SIA_15D')], { account: minter.account })

      // 180 dias depois, recebe mais 440 WC (total 500 WC)
      await networkHelpers.time.increase(180n * UM_DIA)
      await wc.write.mintReward([aluno1.account.address, 440n, motivo('PRES_15D')], { account: minter.account })

      assert.equal(await wc.read.balanceOf([aluno1.account.address]), 500n)
      assert.equal(await wc.read.totalSupply(), 500n)
      assert.equal(await wc.read.saldoExpiravel([aluno1.account.address]), 0n)

      // Avança mais 185 dias (total 365 dias desde o primeiro lote de 60 WC)
      await networkHelpers.time.increase(185n * UM_DIA)

      // balanceOf já reflete imediatamente apenas o saldo válido (440 WC)
      assert.equal(await wc.read.balanceOf([aluno1.account.address]), 440n)
      assert.equal(await wc.read.saldoExpiravel([aluno1.account.address]), 60n)

      const ativos = await wc.read.lotesAtivos([aluno1.account.address])
      assert.equal(ativos.length, 1)
      assert.equal(ativos[0].valor, 440n)

      // Execução da queima on-chain reduz totalSupply em exatamente 60 WC
      await viem.assertions.emitWithArgs(
        wc.write.expirarSaldo([aluno1.account.address], { account: outro.account }),
        wc,
        'TokensExpirados',
        [aluno1.account.address, 60n]
      )

      assert.equal(await wc.read.totalSupply(), 440n)
      assert.equal(await wc.read.balanceOf([aluno1.account.address]), 440n)
      assert.equal(await wc.read.saldoExpiravel([aluno1.account.address]), 0n)
    })

    it('consome lotes mais antigos primeiro (FEFO) ao resgatar, reduzindo o valor expirável', async () => {
      await wc.write.mintReward([aluno1.account.address, 60n, motivo('SIA_15D')], { account: minter.account })
      await networkHelpers.time.increase(100n * UM_DIA)
      await wc.write.mintReward([aluno1.account.address, 440n, motivo('PRES_15D')], { account: minter.account })

      // Aluno gasta 40 WC antes de 1 ano -> desconta do lote de 60 WC (restam 20 WC nele)
      await wc.write.approve([rm.account.address, 40n], { account: aluno1.account })
      await wc.write.transferFrom([aluno1.account.address, rm.account.address, 40n], { account: rm.account })
      assert.equal(await wc.read.balanceOf([aluno1.account.address]), 460n)

      // Completa 1 ano desde o primeiro lote -> apenas os 20 WC remanescentes expiram
      await networkHelpers.time.increase(265n * UM_DIA)
      assert.equal(await wc.read.balanceOf([aluno1.account.address]), 440n)
      assert.equal(await wc.read.saldoExpiravel([aluno1.account.address]), 20n)

      await viem.assertions.emitWithArgs(
        wc.write.expirarSaldo([aluno1.account.address]),
        wc,
        'TokensExpirados',
        [aluno1.account.address, 20n]
      )
      assert.equal(await wc.read.balanceOf([aluno1.account.address]), 440n)
    })

    it('impede aluno de gastar moedas já expiradas e queima automaticamente na tentativa válida', async () => {
      await wc.write.mintReward([aluno1.account.address, 60n, motivo('SIA_15D')], { account: minter.account })
      await networkHelpers.time.increase(180n * UM_DIA)
      await wc.write.mintReward([aluno1.account.address, 100n, motivo('PRES_15D')], { account: minter.account })

      // Passa de 365 dias -> 60 WC vencidos, restam 100 WC válidos
      await networkHelpers.time.increase(186n * UM_DIA)
      await wc.write.approve([rm.account.address, 150n], { account: aluno1.account })

      // Tentar resgatar 120 WC falha pois apenas 100 WC são válidos
      await viem.assertions.revertWithCustomError(
        wc.write.transferFrom([aluno1.account.address, rm.account.address, 120n], { account: rm.account }),
        wc,
        'ERC20InsufficientBalance'
      )

      // Resgatar 50 WC funciona e purga automaticamente os 60 WC expirados
      await viem.assertions.emitWithArgs(
        wc.write.transferFrom([aluno1.account.address, rm.account.address, 50n], { account: rm.account }),
        wc,
        'TokensExpirados',
        [aluno1.account.address, 60n]
      )

      assert.equal(await wc.read.balanceOf([aluno1.account.address]), 50n)
      assert.equal(await wc.read.totalSupply(), 100n) // 50 aluno1 + 50 rm
    })

    it('permite ao diretor alterar o prazo apenas para novas emissões e mantém ordenação FEFO', async () => {
      // Lote 1 com prazo padrão (365 dias)
      await wc.write.mintReward([aluno1.account.address, 60n, motivo('SIA_15D')], { account: minter.account })

      // Diretor reduz prazo para 30 dias (somente novas emissões)
      await viem.assertions.emitWithArgs(
        wc.write.setPeriodoExpiracao([30n * UM_DIA], { account: director.account }),
        wc,
        'PeriodoExpiracaoAtualizado',
        [UM_ANO, 30n * UM_DIA, director.account.address]
      )

      await networkHelpers.time.increase(10n * UM_DIA)
      // Lote 2 com prazo de 30 dias (vence no dia 40 — ANTES do Lote 1 que vence no dia 365)
      await wc.write.mintReward([aluno1.account.address, 100n, motivo('SIMULADO')], { account: minter.account })

      const ativosAntes = await wc.read.lotesAtivos([aluno1.account.address])
      assert.equal(ativosAntes.length, 2)
      // FEFO: Lote 2 (vence dia 40) vem primeiro na fila
      assert.equal(ativosAntes[0].valor, 100n)
      assert.equal(ativosAntes[1].valor, 60n)

      // No dia 41, apenas os 100 WC (Lote 2) expiram; os 60 WC antigos (Lote 1) permanecem intactos
      await networkHelpers.time.increase(31n * UM_DIA)
      assert.equal(await wc.read.balanceOf([aluno1.account.address]), 60n)
      assert.equal(await wc.read.saldoExpiravel([aluno1.account.address]), 100n)

      await viem.assertions.emitWithArgs(
        wc.write.expirarSaldo([aluno1.account.address]),
        wc,
        'TokensExpirados',
        [aluno1.account.address, 100n]
      )
      assert.equal(await wc.read.balanceOf([aluno1.account.address]), 60n)
    })

    it('permite ao diretor desativar expiração definindo prazo como 0 para novas emissões', async () => {
      await wc.write.setPeriodoExpiracao([0n], { account: director.account })
      await wc.write.mintReward([aluno1.account.address, 200n, motivo('CR_SEM')], { account: minter.account })

      // Mesmo após 5 anos, lote com expiraEm == 0 não expira
      await networkHelpers.time.increase(5n * UM_ANO)
      assert.equal(await wc.read.balanceOf([aluno1.account.address]), 200n)
      assert.equal(await wc.read.saldoExpiravel([aluno1.account.address]), 0n)
    })

    it('bloqueia alteração de período por contas sem DIRECTOR_ROLE', async () => {
      await viem.assertions.revertWithCustomError(
        wc.write.setPeriodoExpiracao([180n * UM_DIA], { account: outro.account }),
        wc,
        'AccessControlUnauthorizedAccount'
      )
      await viem.assertions.revertWithCustomError(
        wc.write.setPeriodoExpiracao([180n * UM_DIA], { account: minter.account }),
        wc,
        'AccessControlUnauthorizedAccount'
      )
    })

    it('executa expirarSaldoBatch para múltiplos alunos em uma única transação', async () => {
      await wc.write.mintReward([aluno1.account.address, 60n, motivo('SIA_15D')], { account: minter.account })
      await wc.write.mintReward([aluno2.account.address, 40n, motivo('PRES_15D')], { account: minter.account })

      await networkHelpers.time.increase(UM_ANO + 1n)

      const hash = await wc.write.expirarSaldoBatch([[aluno1.account.address, aluno2.account.address, outro.account.address]])
      await viem.assertions.emitWithArgs(hash, wc, 'TokensExpirados', [aluno1.account.address, 60n])
      await viem.assertions.emitWithArgs(hash, wc, 'TokensExpirados', [aluno2.account.address, 40n])

      assert.equal(await wc.read.totalSupply(), 0n)
    })

    it('não expira moedas custodiadas no RedemptionManager', async () => {
      await wc.write.mintReward([aluno1.account.address, 100n, motivo('SIA_15D')], { account: minter.account })
      await wc.write.approve([rm.account.address, 100n], { account: aluno1.account })
      await wc.write.transferFrom([aluno1.account.address, rm.account.address, 100n], { account: rm.account })

      await networkHelpers.time.increase(2n * UM_ANO)
      assert.equal(await wc.read.balanceOf([rm.account.address]), 100n)
      assert.equal(await wc.read.saldoExpiravel([rm.account.address]), 0n)
    })
  })

  // ---- Pausa de Emergência (ERC20Pausable) e Limite de Lote ----

  describe('Pausa de Emergência e Limite de Lote', function () {
    it('permite pausar com PAUSER_ROLE bloqueando emissões, transferências e queimas, e retomar com unpause', async () => {
      await wc.write.mintReward([aluno1.account.address, 100n, motivo('SIA_15D')], { account: minter.account })
      await wc.write.approve([rm.account.address, 50n], { account: aluno1.account })

      await wc.write.pause({ account: pauser.account })
      assert.equal(await wc.read.paused(), true)

      await viem.assertions.revertWithCustomError(
        wc.write.mintReward([aluno1.account.address, 10n, motivo('SIA_15D')], { account: minter.account }),
        wc,
        'EnforcedPause'
      )
      await viem.assertions.revertWithCustomError(
        wc.write.mintRewardBatch([[aluno1.account.address], [10n], [motivo('SIA_15D')]], { account: minter.account }),
        wc,
        'EnforcedPause'
      )
      await viem.assertions.revertWithCustomError(
        wc.write.transferFrom([aluno1.account.address, rm.account.address, 20n], { account: rm.account }),
        wc,
        'EnforcedPause'
      )
      await viem.assertions.revertWithCustomError(
        wc.write.burn([10n], { account: aluno1.account }),
        wc,
        'EnforcedPause'
      )

      await wc.write.unpause({ account: pauser.account })
      assert.equal(await wc.read.paused(), false)

      await wc.write.mintReward([aluno1.account.address, 10n, motivo('SIA_15D')], { account: minter.account })
      assert.equal(await wc.read.balanceOf([aluno1.account.address]), 110n)
    })

    it('bloqueia pause e unpause por contas sem PAUSER_ROLE', async () => {
      await viem.assertions.revertWithCustomError(
        wc.write.pause({ account: outro.account }),
        wc,
        'AccessControlUnauthorizedAccount'
      )
      await viem.assertions.revertWithCustomError(
        wc.write.pause({ account: minter.account }),
        wc,
        'AccessControlUnauthorizedAccount'
      )

      await wc.write.pause({ account: pauser.account })
      await viem.assertions.revertWithCustomError(
        wc.write.unpause({ account: outro.account }),
        wc,
        'AccessControlUnauthorizedAccount'
      )
    })

    it('recusa mintRewardBatch acima de MAX_BATCH_SIZE', async () => {
      const max = Number(await wc.read.MAX_BATCH_SIZE())
      const alunos = Array.from({ length: max + 1 }, () => aluno1.account.address)
      const valores = Array.from({ length: max + 1 }, () => 1n)
      const motivos = Array.from({ length: max + 1 }, () => motivo('SIA_15D'))

      await viem.assertions.revertWith(
        wc.write.mintRewardBatch([alunos, valores, motivos], { account: minter.account }),
        'WydenCoin: lote excede MAX_BATCH_SIZE'
      )
    })
  })

  // ---- Comportamentos existentes preservados ----

  it('[atenção] aluno consegue enviar moedas direto ao RedemptionManager, sem resgate registrado', async () => {
    await wc.write.mintReward([aluno1.account.address, 100n, motivo('SIM_FEZ')], { account: minter.account })
    await wc.write.transfer([rm.account.address, 50n], { account: aluno1.account })
    assert.equal(await wc.read.balanceOf([rm.account.address]), 50n)
  })

  it('[atenção] aluno consegue queimar as próprias moedas (ERC20Burnable)', async () => {
    await wc.write.mintReward([aluno1.account.address, 100n, motivo('SIM_FEZ')], { account: minter.account })
    await wc.write.burn([100n], { account: aluno1.account })
    assert.equal(await wc.read.balanceOf([aluno1.account.address]), 0n)
  })

  it('[atenção] sem RedemptionManager definido, ninguém transfere (inclusive o resgate)', async () => {
    const wc2 = await viem.deployContract('WydenCoin')
    await wc2.write.grantRole([await wc2.read.MINTER_ROLE(), minter.account.address])
    await wc2.write.mintReward([aluno1.account.address, 10n, motivo('SIA_15D')], { account: minter.account })
    await viem.assertions.revert(
      wc2.write.transfer([aluno2.account.address, 1n], { account: aluno1.account })
    )
  })

  it('[medida] gas de um lote de 100 alunos', async () => {
    const alunos = Array.from({ length: 100 }, () => privateKeyToAccount(generatePrivateKey()).address)
    const hash = await wc.write.mintRewardBatch([
      alunos,
      alunos.map(() => 20n),
      alunos.map(() => motivo('SIA_15D'))
    ], { account: minter.account })
    const rc = await publicClient.waitForTransactionReceipt({ hash })
    console.log('      gas lote 100:', rc.gasUsed.toString())
  })
})
