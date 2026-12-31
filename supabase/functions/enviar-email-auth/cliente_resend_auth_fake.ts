// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import type {
  InterfaceClienteResendAuth,
  ParametrosEnvioEmailAuth,
  ResultadoEnvioEmailAuthResend,
} from "./cliente_resend_auth.ts";

/**
 * Fake determinístico em memória para `InterfaceClienteResendAuth` usado em testes.
 */
export class ClienteResendAuthFake implements InterfaceClienteResendAuth {
  public readonly enviados: ParametrosEnvioEmailAuth[] = [];
  public erroEnvio: Error | null = null;

  public async enviarEmailAuth(
    parametros: ParametrosEnvioEmailAuth,
  ): Promise<ResultadoEnvioEmailAuthResend> {
    if (this.erroEnvio) {
      throw this.erroEnvio;
    }
    this.enviados.push(parametros);
    return { id: `resend-fake-${this.enviados.length}` };
  }
}
