// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import { assertEquals, assertRejects } from "@std/assert";
import {
  ClienteSupabasePainelFake,
  ErroDominioPainel,
} from "./cliente_supabase_painel_fake.ts";

Deno.test("cliente_supabase_painel_fake: valida JWT, vincula primeiro login confirmado e protege contra account takeover", async () => {
  const fake = new ClienteSupabasePainelFake();
  fake.registrarUsuarioAuth("jwt-admin", {
    userId: "u-admin-1",
    email: "admin@arestaclimb.com",
    emailConfirmado: true,
  });
  fake.registrarUsuarioAuth("jwt-nao-conf", {
    userId: "u-dev-1",
    email: "dev@arestaclimb.com",
    emailConfirmado: false,
  });

  assertEquals(await fake.validarJwtUsuario("jwt-invalido"), null);
  assertEquals((await fake.validarJwtUsuario("jwt-admin"))?.userId, "u-admin-1");

  // Pré-cadastra admin e dev
  const contaAdmin = await fake.salvarContaPainel("u-bootstrap", {
    email: "ADMIN@arestaclimb.com",
    papel: "admin",
    croquis_permitidos: [],
  });
  await fake.salvarContaPainel("u-bootstrap", {
    email: "dev@arestaclimb.com",
    papel: "dev",
    croquis_permitidos: [],
  });

  // E-mail não confirmado não vincula (fail-closed)
  const resNaoConf = await fake.resolverSessaoPainel({
    userId: "u-dev-1",
    email: "dev@arestaclimb.com",
    emailConfirmado: false,
  });
  assertEquals(resNaoConf.autorizado, false);

  // Primeiro login confirmado vincula e grava auditoria
  const resAdmin = await fake.resolverSessaoPainel({
    userId: "u-admin-1",
    email: "admin@arestaclimb.com",
    emailConfirmado: true,
  });
  assertEquals(resAdmin.autorizado, true);
  assertEquals(resAdmin.papel, "admin");

  const lista = await fake.listarContasEAuditoria();
  assertEquals(
    lista.auditoria_recente.some((a) => a.acao === "USER_ID_VINCULADO_PRIMEIRO_LOGIN"),
    true,
  );

  // Exclusão de auth.users (ON DELETE SET NULL) desativa e bloqueia auto-amarração futura
  fake.simularExclusaoUsuarioAuth("u-admin-1");
  const resReciclado = await fake.resolverSessaoPainel({
    userId: "u-atacante",
    email: "admin@arestaclimb.com",
    emailConfirmado: true,
  });
  assertEquals(resReciclado.autorizado, false);

  // Re-provisionamento explícito por admin libera nova vinculação
  await fake.salvarContaPainel("u-bootstrap", {
    email: "admin@arestaclimb.com",
    papel: "admin",
    croquis_permitidos: [],
    ativo: true,
  });
  const resNovoAdmin = await fake.resolverSessaoPainel({
    userId: "u-novo-admin",
    email: "admin@arestaclimb.com",
    emailConfirmado: true,
  });
  assertEquals(resNovoAdmin.autorizado, true);
  assertEquals(resNovoAdmin.conta_id, contaAdmin.id);
});

Deno.test("cliente_supabase_painel_fake: nega carência de exclusão, protege ultimo admin vinculado (409) e permite re-convite sem colisao", async () => {
  const fake = new ClienteSupabasePainelFake();
  const contaAdmin = await fake.salvarContaPainel("u-boot", {
    email: "admin@arestaclimb.com",
    papel: "admin",
    croquis_permitidos: [],
  });
  await fake.resolverSessaoPainel({
    userId: "u-admin",
    email: "admin@arestaclimb.com",
    emailConfirmado: true,
  });

  // Segundo admin apenas pré-cadastrado (user_id null) não libera revogação do único admin vinculado
  const adminNaoVinculado = await fake.salvarContaPainel("u-admin", {
    email: "admin2@arestaclimb.com",
    papel: "admin",
    croquis_permitidos: [],
  });

  await assertRejects(
    () => fake.revogarContaPainel("u-admin", contaAdmin.id),
    ErroDominioPainel,
    "último administrador",
  );
  await assertRejects(
    () =>
      fake.salvarContaPainel("u-admin", {
        email: "admin@arestaclimb.com",
        papel: "dev",
        croquis_permitidos: [],
      }),
    ErroDominioPainel,
    "último administrador",
  );

  // Revogar admin pré-cadastrado (user_id null) é permitido quando não protegido
  assertEquals(adminNaoVinculado.protegido, false);
  const revPre = await fake.revogarContaPainel("u-admin", adminNaoVinculado.id);
  assertEquals(revPre.revogada, true);

  // Admin marcado como protegido não pode ser revogado nem rebaixado mesmo existindo outro admin vinculado
  const adminProtegido = await fake.salvarContaPainel("u-admin", {
    email: "fundador@arestaclimb.com",
    papel: "admin",
    croquis_permitidos: [],
  });
  fake.marcarContaProtegida("fundador@arestaclimb.com", true);
  const listaComProtegido = await fake.listarContasEAuditoria();
  assertEquals(
    listaComProtegido.contas.find((c) => c.id === adminProtegido.id)?.protegido,
    true,
  );
  const errRevProtegido = await assertRejects(
    () => fake.revogarContaPainel("u-admin", adminProtegido.id),
    ErroDominioPainel,
    "administrador protegido",
  );
  assertEquals(errRevProtegido.statusHttp, 409);
  assertEquals(errRevProtegido.codigo, "ADMIN_PROTEGIDO");
  const errRebaixarProtegido = await assertRejects(
    () =>
      fake.salvarContaPainel("u-admin", {
        email: "fundador@arestaclimb.com",
        papel: "dev",
        croquis_permitidos: [],
      }),
    ErroDominioPainel,
    "administrador protegido",
  );
  assertEquals(errRebaixarProtegido.statusHttp, 409);
  assertEquals(errRebaixarProtegido.codigo, "ADMIN_PROTEGIDO");
  // Salvar mantendo admin ativo continua permitido
  const salvoProtegido = await fake.salvarContaPainel("u-admin", {
    email: "fundador@arestaclimb.com",
    papel: "admin",
    croquis_permitidos: [],
    ativo: true,
  });
  assertEquals(salvoProtegido.protegido, true);

  // Revogar conta inexistente retorna 404
  await assertRejects(
    () => fake.revogarContaPainel("u-admin", "conta-inexistente"),
    ErroDominioPainel,
    "não encontrada",
  );

  // Autor com croquis + carência de exclusão + re-convite com novo e-mail após revogação
  const contaAutor = await fake.salvarContaPainel("u-admin", {
    email: "autor@arestaclimb.com",
    papel: "autor_croqui",
    croquis_permitidos: ["br_mg_cipo", "br_mg_cipo", ""],
  });
  assertEquals(contaAutor.croquis_permitidos, ["br_mg_cipo"]);

  await fake.resolverSessaoPainel({
    userId: "u-autor",
    email: "autor@arestaclimb.com",
    emailConfirmado: true,
  });

  fake.marcarUsuarioEmCarenciaExclusao("u-autor", true);
  assertEquals(
    (await fake.resolverSessaoPainel({
      userId: "u-autor",
      email: "autor@arestaclimb.com",
      emailConfirmado: true,
    })).autorizado,
    false,
  );
  fake.marcarUsuarioEmCarenciaExclusao("u-autor", false);

  await fake.revogarContaPainel("u-admin", contaAutor.id);
  await fake.salvarContaPainel("u-admin", {
    email: "autor-novo@arestaclimb.com",
    papel: "dev",
    croquis_permitidos: [],
  });
  const reconvidado = await fake.resolverSessaoPainel({
    userId: "u-autor",
    email: "autor-novo@arestaclimb.com",
    emailConfirmado: true,
  });
  assertEquals(reconvidado.autorizado, true);
  assertEquals(reconvidado.papel, "dev");

  // Reativar o e-mail antigo quando o user_id já está ativo em outro e-mail -> 409
  const errConflito = await assertRejects(
    () =>
      fake.salvarContaPainel("u-admin", {
        email: "autor@arestaclimb.com",
        papel: "dev",
        croquis_permitidos: [],
        ativo: true,
      }),
    ErroDominioPainel,
    "outra conta ativa",
  );
  assertEquals(errConflito.statusHttp, 409);

  const snap = await fake.obterSnapshotSaudeBanco();
  assertEquals(snap.tamanho_banco_bytes > 0, true);

  await assertRejects(
    () =>
      fake.salvarContaPainel("u-admin", {
        email: "usuario@",
        papel: "dev",
        croquis_permitidos: [],
      }),
    ErroDominioPainel,
    "inválido",
  );

  fake.erroForcadoAuth = "Auth 503";
  await assertRejects(() => fake.validarJwtUsuario("qualquer"), Error, "Auth 503");

  const estadoClima = await fake.obterEstadoOrquestradorClima();
  assertEquals(estadoClima !== null, true);
  fake.erroForcadoEstadoClima = "Estado clima indisponivel";
  await assertRejects(
    () => fake.obterEstadoOrquestradorClima(),
    Error,
    "Estado clima indisponivel",
  );
});
