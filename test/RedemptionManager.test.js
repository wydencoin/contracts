import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import hre from 'hardhat'
import { getAddress, stringToHex } from 'viem'

const motivo = (s) => stringToHex(s, { size: 32 })

describe('RedemptionManager', function () {
  let wc, rm, viem, networkHelpers
  let admin, minter, confirmer, manager, aluno1, aluno2, outro

  beforeEach(async () => {
    ;({ viem, networkHelpers } = await hre.network.getOrCreate())
    ;[admin, minter, confirmer, manager, aluno1, aluno2, outro] = await viem.getWalletClients()

    // Deploy WydenCoin
    wc = await viem.deployContract('WydenCoin')
    await wc.write.grantRole([await wc.read.MINTER_ROLE(), minter.account.address])

    // Deploy RedemptionManager passando o endereço do WydenCoin
    rm = await viem.deployContract('RedemptionManager', [wc.address])

    // Autoriza o RedemptionManager no contrato WydenCoin
    await wc.write.setRedemptionManager([rm.address])

    // Concede roles no RedemptionManager
    await rm.write.grantRole([await rm.read.CONFIRMER_ROLE(), confirmer.account.address])
    await rm.write.grantRole([await rm.read.MANAGER_ROLE(), manager.account.address])

    // Emite moedas para os alunos
    await wc.write.mintReward([aluno1.account.address, 100n, motivo('SIA_15D')], { account: minter.account })
    await wc.write.mintReward([aluno2.account.address, 50n, motivo('PRES_15D')], { account: minter.account })
  })

  it('inicializa com token correto e admin configurado', async () => {
    assert.equal(getAddress(await rm.read.token()), getAddress(wc.address))
    assert.equal(await rm.read.hasRole([await rm.read.DEFAULT_ADMIN_ROLE(), admin.account.address]), true)
    assert.equal(await rm.read.hasRole([await rm.read.CONFIRMER_ROLE(), confirmer.account.address]), true)
    assert.equal(await rm.read.hasRole([await rm.read.MANAGER_ROLE(), manager.account.address]), true)
  })

  describe('resgatar', function () {
    it('bloqueia moedas com sucesso gerando resgate pendente e evento', async () => {
      const valor = 30n
      const beneficioId = 1n
      const agora = BigInt(await networkHelpers.time.latest())
      const expiraEm = agora + 86400n // 24h

      // Aluno aprova o RedemptionManager a debitar as moedas
      await wc.write.approve([rm.address, valor], { account: aluno1.account })

      await viem.assertions.emitWithArgs(
        rm.write.resgatar([beneficioId, valor, expiraEm], { account: aluno1.account }),
        rm,
        'ResgateCriado',
        [1n, aluno1.account.address, beneficioId, valor, expiraEm]
      )

      // Saldo do aluno reduzido e saldo do contrato incrementado
      assert.equal(await wc.read.balanceOf([aluno1.account.address]), 70n)
      assert.equal(await wc.read.balanceOf([rm.address]), 30n)

      const [aluno, resgateBeneficioId, resgateValor, resgateExpiraEm, status] = await rm.read.resgates([1n])
      assert.equal(getAddress(aluno), getAddress(aluno1.account.address))
      assert.equal(resgateBeneficioId, beneficioId)
      assert.equal(resgateValor, valor)
      assert.equal(resgateExpiraEm, expiraEm)
      assert.equal(status, 0) // 0 = Resgatado
    })

    it('falha ao tentar resgatar sem aprovação suficiente', async () => {
      const agora = BigInt(await networkHelpers.time.latest())
      const expiraEm = agora + 3600n
      await viem.assertions.revertWithCustomError(
        rm.write.resgatar([1n, 30n, expiraEm], { account: aluno1.account }),
        wc,
        'ERC20InsufficientAllowance'
      )
    })

    it('falha ao tentar resgatar valor maior que o saldo do aluno', async () => {
      const agora = BigInt(await networkHelpers.time.latest())
      const expiraEm = agora + 3600n
      await wc.write.approve([rm.address, 200n], { account: aluno1.account })
      await viem.assertions.revertWithCustomError(
        rm.write.resgatar([1n, 200n, expiraEm], { account: aluno1.account }),
        wc,
        'ERC20InsufficientBalance'
      )
    })
  })

  describe('confirmarUso', function () {
    let expiraEm

    beforeEach(async () => {
      const agora = BigInt(await networkHelpers.time.latest())
      expiraEm = agora + 86400n
      await wc.write.approve([rm.address, 40n], { account: aluno1.account })
      await rm.write.resgatar([1n, 40n, expiraEm], { account: aluno1.account })
    })

    it('queima as moedas e marca status Utilizado quando chamado por CONFIRMER_ROLE', async () => {
      const supplyAntes = await wc.read.totalSupply()
      await viem.assertions.emitWithArgs(
        rm.write.confirmarUso([1n], { account: confirmer.account }),
        rm,
        'ResgateUtilizado',
        [1n]
      )

      const [, , , , status] = await rm.read.resgates([1n])
      assert.equal(status, 1) // 1 = Utilizado

      // Tokens do contrato foram queimados
      assert.equal(await wc.read.balanceOf([rm.address]), 0n)
      assert.equal(await wc.read.totalSupply(), supplyAntes - 40n)
    })

    it('reverte se chamado por conta sem CONFIRMER_ROLE', async () => {
      await viem.assertions.revertWithCustomError(
        rm.write.confirmarUso([1n], { account: outro.account }),
        rm,
        'AccessControlUnauthorizedAccount'
      )
    })

    it('reverte se o resgate já expirou', async () => {
      // Avança o tempo além do prazo de expiração
      await networkHelpers.time.increaseTo(expiraEm + 10n)

      await viem.assertions.revertWith(
        rm.write.confirmarUso([1n], { account: confirmer.account }),
        'Resgate expirado'
      )
    })

    it('reverte se o resgate já foi utilizado anteriormente', async () => {
      await rm.write.confirmarUso([1n], { account: confirmer.account })
      await viem.assertions.revertWith(
        rm.write.confirmarUso([1n], { account: confirmer.account }),
        'Resgate nao esta pendente'
      )
    })
  })

  describe('cancelar', function () {
    beforeEach(async () => {
      const agora = BigInt(await networkHelpers.time.latest())
      const expiraEm = agora + 86400n
      await wc.write.approve([rm.address, 40n], { account: aluno1.account })
      await rm.write.resgatar([1n, 40n, expiraEm], { account: aluno1.account })
    })

    it('cancela e restitui o saldo integral do aluno quando chamado por MANAGER_ROLE', async () => {
      await viem.assertions.emitWithArgs(
        rm.write.cancelar([1n], { account: manager.account }),
        rm,
        'ResgateCancelado',
        [1n]
      )

      const [, , , , status] = await rm.read.resgates([1n])
      assert.equal(status, 2) // 2 = Cancelado
      assert.equal(await wc.read.balanceOf([aluno1.account.address]), 100n)
      assert.equal(await wc.read.balanceOf([rm.address]), 0n)
    })

    it('reverte se chamado por conta sem MANAGER_ROLE', async () => {
      await viem.assertions.revertWithCustomError(
        rm.write.cancelar([1n], { account: aluno1.account }),
        rm,
        'AccessControlUnauthorizedAccount'
      )
    })

    it('reverte se o resgate não estiver no status pendente', async () => {
      await rm.write.cancelar([1n], { account: manager.account })
      await viem.assertions.revertWith(
        rm.write.cancelar([1n], { account: manager.account }),
        'Resgate nao pendente'
      )
    })
  })

  describe('expirar', function () {
    let expiraEm

    beforeEach(async () => {
      const agora = BigInt(await networkHelpers.time.latest())
      expiraEm = agora + 3600n // 1 hora
      await wc.write.approve([rm.address, 25n], { account: aluno1.account })
      await rm.write.resgatar([1n, 25n, expiraEm], { account: aluno1.account })
    })

    it('reverte se tentado expirar ainda dentro do prazo de validade', async () => {
      await viem.assertions.revertWith(
        rm.write.expirar([1n], { account: manager.account }),
        'Ainda no prazo'
      )
    })

    it('restitui as moedas ao aluno após o decurso do prazo', async () => {
      await networkHelpers.time.increaseTo(expiraEm + 1n)

      await viem.assertions.emitWithArgs(
        rm.write.expirar([1n], { account: manager.account }),
        rm,
        'ResgateExpirado',
        [1n]
      )

      const [, , , , status] = await rm.read.resgates([1n])
      assert.equal(status, 3) // 3 = Expirado
      assert.equal(await wc.read.balanceOf([aluno1.account.address]), 100n)
      assert.equal(await wc.read.balanceOf([rm.address]), 0n)
    })

    it('reverte se chamado por conta sem MANAGER_ROLE', async () => {
      await networkHelpers.time.increaseTo(expiraEm + 1n)
      await viem.assertions.revertWithCustomError(
        rm.write.expirar([1n], { account: outro.account }),
        rm,
        'AccessControlUnauthorizedAccount'
      )
    })
  })
})
