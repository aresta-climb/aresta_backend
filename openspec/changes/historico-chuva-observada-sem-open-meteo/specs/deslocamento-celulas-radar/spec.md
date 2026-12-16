# Spec Delta

## ADDED Requirements

### Requirement: Deslocamento de células de chuva medido entre quadros do radar
O coletor SHALL medir o deslocamento de cada bolha de chuva por correlação entre o quadro de radar mais recente e o quadro de cerca de 20 min antes, publicando `deslocamento_rumo_graus`, `deslocamento_kmh` e `fonte_deslocamento`, e jamais inferir direção quando a medição não for confiável.

#### Scenario: Célula com correspondência clara entre quadros
- **WHEN** a célula atual possui ao menos 4 pontos chuvosos e a correlação máxima com o quadro anterior deslocado é de pelo menos `0,5`, fora da borda da janela de busca
- **THEN** o sistema SHALL publicar `fonte_deslocamento = radar` com rumo (graus a partir do norte, para onde se move) e velocidade derivados do deslocamento refinado e do intervalo real entre os quadros

#### Scenario: Medição impossível ou ambígua
- **WHEN** o quadro anterior está indisponível, a célula é pequena demais, a correlação é baixa ou o pico está na borda da janela de busca
- **THEN** o sistema SHALL publicar `fonte_deslocamento = indisponivel` com rumo e velocidade `0`

#### Scenario: Quadro anterior indisponível
- **WHEN** o catálogo do radar não possui quadro anterior ou suas tiles falham
- **THEN** o sistema SHALL registrar `radar_quadro_anterior` com falha em `saude_fontes`, mantendo as bolhas atuais publicadas
