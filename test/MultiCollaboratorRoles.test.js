const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  validateParams,
  loadDeployedAddress,
  executeRoleAction
} = require("../scripts/manage_roles");

const motivo = (s) => ethers.encodeBytes32String(s);

describe("Gerenciamento de Roles para Multiplos Colaboradores", function () {
  let wc, rm, admin, colab1, colab2, gestor1, gestor2, aluno, naoAutorizado;

  beforeEach(async () => {
    [admin, colab1, colab2, gestor1, gestor2, aluno, naoAutorizado] = await ethers.getSigners();

    wc = await ethers.deployContract("WydenCoin");
    rm = await ethers.deployContract("RedemptionManager", [await wc.getAddress()]);
    await wc.setRedemptionManager(await rm.getAddress());

    await wc.grantRole(await wc.MINTER_ROLE(), admin.address);
    await wc.mintReward(aluno.address, 200, motivo("SIA_15D"));
  });

  describe("Multiplos operadores no RedemptionManager", function () {
    it("permite multiplos CONFIRMER_ROLE simultaneos e bloqueia apenas quem foi revogado", async () => {
      const CONFIRMER_ROLE = await rm.CONFIRMER_ROLE();

      await rm.grantRole(CONFIRMER_ROLE, colab1.address);
      await rm.grantRole(CONFIRMER_ROLE, colab2.address);

      expect(await rm.hasRole(CONFIRMER_ROLE, colab1.address)).to.be.true;
      expect(await rm.hasRole(CONFIRMER_ROLE, colab2.address)).to.be.true;

      const expiraEm = BigInt(await time.latest()) + 86400n;
      await wc.connect(aluno).approve(await rm.getAddress(), 90);
      await rm.connect(aluno).resgatar(1, 30, expiraEm); // id 1
      await rm.connect(aluno).resgatar(2, 30, expiraEm); // id 2
      await rm.connect(aluno).resgatar(3, 30, expiraEm); // id 3

      // Ambos colaboradores confirmam vouchers distintos em paralelo
      await expect(rm.connect(colab1).confirmarUso(1)).to.emit(rm, "ResgateUtilizado").withArgs(1);
      await expect(rm.connect(colab2).confirmarUso(2)).to.emit(rm, "ResgateUtilizado").withArgs(2);

      // Revoga apenas colab1
      await rm.revokeRole(CONFIRMER_ROLE, colab1.address);
      expect(await rm.hasRole(CONFIRMER_ROLE, colab1.address)).to.be.false;
      expect(await rm.hasRole(CONFIRMER_ROLE, colab2.address)).to.be.true;

      // colab1 perde acesso imediatamente, enquanto colab2 continua operando
      await expect(rm.connect(colab1).confirmarUso(3))
        .to.be.revertedWithCustomError(rm, "AccessControlUnauthorizedAccount")
        .withArgs(colab1.address, CONFIRMER_ROLE);

      await expect(rm.connect(colab2).confirmarUso(3)).to.emit(rm, "ResgateUtilizado").withArgs(3);
    });

    it("permite multiplos MANAGER_ROLE simultaneos e bloqueia gestor revogado", async () => {
      const MANAGER_ROLE = await rm.MANAGER_ROLE();

      await rm.grantRole(MANAGER_ROLE, gestor1.address);
      await rm.grantRole(MANAGER_ROLE, gestor2.address);

      const agora = BigInt(await time.latest());
      const expiraCurto = agora + 600n;
      const expiraLongo = agora + 86400n;

      await wc.connect(aluno).approve(await rm.getAddress(), 75);
      await rm.connect(aluno).resgatar(10, 25, expiraLongo); // id 1
      await rm.connect(aluno).resgatar(11, 25, expiraCurto); // id 2
      await rm.connect(aluno).resgatar(12, 25, expiraLongo); // id 3

      // gestor1 cancela o resgate 1
      await expect(rm.connect(gestor1).cancelar(1)).to.emit(rm, "ResgateCancelado").withArgs(1);

      // Revoga gestor1 e avanca tempo para expiracao do resgate 2
      await rm.revokeRole(MANAGER_ROLE, gestor1.address);
      await time.increaseTo(expiraCurto + 10n);

      await expect(rm.connect(gestor1).expirar(2))
        .to.be.revertedWithCustomError(rm, "AccessControlUnauthorizedAccount")
        .withArgs(gestor1.address, MANAGER_ROLE);

      await expect(rm.connect(gestor1).cancelar(3))
        .to.be.revertedWithCustomError(rm, "AccessControlUnauthorizedAccount")
        .withArgs(gestor1.address, MANAGER_ROLE);

      // gestor2 segue autorizado para expirar e cancelar
      await expect(rm.connect(gestor2).expirar(2)).to.emit(rm, "ResgateExpirado").withArgs(2);
      await expect(rm.connect(gestor2).cancelar(3)).to.emit(rm, "ResgateCancelado").withArgs(3);
    });
  });

  describe("Multiplos colaboradores no WydenCoin", function () {
    it("permite multiplos MINTER_ROLE, DIRECTOR_ROLE e PAUSER_ROLE com revogacao individual", async () => {
      const MINTER_ROLE = await wc.MINTER_ROLE();
      const DIRECTOR_ROLE = await wc.DIRECTOR_ROLE();
      const PAUSER_ROLE = await wc.PAUSER_ROLE();

      await wc.grantRole(MINTER_ROLE, colab1.address);
      await wc.grantRole(MINTER_ROLE, colab2.address);
      await wc.grantRole(DIRECTOR_ROLE, gestor1.address);
      await wc.grantRole(DIRECTOR_ROLE, gestor2.address);
      await wc.grantRole(PAUSER_ROLE, colab1.address);
      await wc.grantRole(PAUSER_ROLE, colab2.address);

      // Emissoes por ambos os minters
      await wc.connect(colab1).mintReward(aluno.address, 10, motivo("SIA_15D"));
      await wc.connect(colab2).mintReward(aluno.address, 15, motivo("SIMULADO"));
      expect(await wc.balanceOf(aluno.address)).to.equal(225n);

      // Alteracao de expiracao por ambos diretores
      await wc.connect(gestor1).setPeriodoExpiracao(180 * 86400);
      expect(await wc.periodoExpiracao()).to.equal(180n * 86400n);
      await wc.connect(gestor2).setPeriodoExpiracao(90 * 86400);
      expect(await wc.periodoExpiracao()).to.equal(90n * 86400n);

      // Pausa por colab1 e retomada por colab2
      await wc.connect(colab1).pause();
      expect(await wc.paused()).to.be.true;
      await wc.connect(colab2).unpause();
      expect(await wc.paused()).to.be.false;

      // Revogacoes individuais
      await wc.revokeRole(MINTER_ROLE, colab1.address);
      await wc.revokeRole(DIRECTOR_ROLE, gestor1.address);
      await wc.revokeRole(PAUSER_ROLE, colab1.address);

      await expect(wc.connect(colab1).mintReward(aluno.address, 5, motivo("SIA_15D")))
        .to.be.revertedWithCustomError(wc, "AccessControlUnauthorizedAccount")
        .withArgs(colab1.address, MINTER_ROLE);

      await expect(wc.connect(gestor1).setPeriodoExpiracao(365 * 86400))
        .to.be.revertedWithCustomError(wc, "AccessControlUnauthorizedAccount")
        .withArgs(gestor1.address, DIRECTOR_ROLE);

      await expect(wc.connect(colab1).pause())
        .to.be.revertedWithCustomError(wc, "AccessControlUnauthorizedAccount")
        .withArgs(colab1.address, PAUSER_ROLE);

      // Colaboradores remanescentes continuam operando
      await wc.connect(colab2).mintReward(aluno.address, 5, motivo("SIA_15D"));
      expect(await wc.balanceOf(aluno.address)).to.equal(230n);
    });
  });

  describe("Script CLI scripts/manage_roles.js", function () {
    it("valida parametros obrigatorios de acao, contrato, role e endereco", () => {
      expect(() => validateParams({
        action: "invalida",
        contractName: "WydenCoin",
        roleName: "MINTER_ROLE",
        targetAddress: colab1.address
      })).to.throw(/Acao invalida/);

      expect(() => validateParams({
        action: "grant",
        contractName: "ContratoDesconhecido",
        roleName: "MINTER_ROLE",
        targetAddress: colab1.address
      })).to.throw(/Contrato invalido/);

      expect(() => validateParams({
        action: "grant",
        contractName: "WydenCoin",
        roleName: "CONFIRMER_ROLE",
        targetAddress: colab1.address
      })).to.throw(/Role invalida/);

      expect(() => validateParams({
        action: "check",
        contractName: "RedemptionManager",
        roleName: "CONFIRMER_ROLE",
        targetAddress: "0x123"
      })).to.throw(/Endereco de destino invalido/);
    });

    it("executa check, grant (com idempotencia), revoke e bloqueia signatario sem DEFAULT_ADMIN_ROLE", async () => {
      const paramsCheck = validateParams({
        action: "check",
        contractName: "RedemptionManager",
        roleName: "CONFIRMER_ROLE",
        targetAddress: colab1.address
      });

      const resInicial = await executeRoleAction({ ...paramsCheck, contract: rm, signer: admin });
      expect(resInicial.hasRole).to.be.false;

      const paramsGrant = validateParams({
        action: "grant",
        contractName: "RedemptionManager",
        roleName: "CONFIRMER_ROLE",
        targetAddress: colab1.address
      });

      // Signatario sem DEFAULT_ADMIN_ROLE deve ser bloqueado antes da tx
      await expect(
        executeRoleAction({ ...paramsGrant, contract: rm, signer: naoAutorizado })
      ).to.be.rejectedWith(/nao possui DEFAULT_ADMIN_ROLE/);

      // Concessao pelo admin
      const resGrant = await executeRoleAction({ ...paramsGrant, contract: rm, signer: admin });
      expect(resGrant.changed).to.be.true;
      expect(resGrant.txHash).to.be.a("string");

      // Idempotencia na segunda concessao
      const resGrantRepetido = await executeRoleAction({ ...paramsGrant, contract: rm, signer: admin });
      expect(resGrantRepetido.changed).to.be.false;

      const resCheckAtivo = await executeRoleAction({ ...paramsCheck, contract: rm, signer: admin });
      expect(resCheckAtivo.hasRole).to.be.true;

      // Revogacao pelo admin
      const paramsRevoke = validateParams({
        action: "revoke",
        contractName: "RedemptionManager",
        roleName: "CONFIRMER_ROLE",
        targetAddress: colab1.address
      });
      const resRevoke = await executeRoleAction({ ...paramsRevoke, contract: rm, signer: admin });
      expect(resRevoke.changed).to.be.true;

      const resCheckFinal = await executeRoleAction({ ...paramsCheck, contract: rm, signer: admin });
      expect(resCheckFinal.hasRole).to.be.false;
    });

    it("carrega enderecos a partir de addresses.json e falha quando ausente", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wydencoin-roles-"));
      const tmpFile = path.join(tmpDir, "addresses.json");

      try {
        expect(() => loadDeployedAddress("WydenCoin", tmpFile)).to.throw(/nao encontrado/);

        fs.writeFileSync(tmpFile, JSON.stringify({
          WydenCoin: await wc.getAddress(),
          RedemptionManager: await rm.getAddress()
        }));

        expect(loadDeployedAddress("WydenCoin", tmpFile)).to.equal(await wc.getAddress());
        expect(loadDeployedAddress("RedemptionManager", tmpFile)).to.equal(await rm.getAddress());
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
