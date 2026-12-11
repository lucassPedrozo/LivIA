/**
 * Widget da LivIA.
 *
 * Três trabalhos: falar o protocolo do endpoint, encenar o ritmo de quem
 * digita, e não atrapalhar quem só quer preencher o formulário.
 *
 * O ritmo é daqui, não do servidor. Um sleep() no PHP seguraria um processo do
 * PHP-FPM pelo tempo inteiro da encenação, e processo preso é o gargalo de
 * rodar isto dentro do WordPress. O servidor entrega no ritmo da API; quem
 * espera, pausa e revela palavra por palavra é o navegador — de graça.
 *
 * A conversa fica no sessionStorage da aba. Quem passa da página do briefing
 * para a de exemplos e volta não recomeça do zero, que é o que uma pessoa
 * esperaria de uma conversa.
 */
( function () {
	'use strict';

	var cfg = window.LiviaCfg || {};

	// Uma vez que o streaming se mostrou inviável nesta stack, não adianta
	// tentar de novo a cada pergunta: o cliente pagaria a espera da falha.
	var semStreaming = false;

	var semAnimacao = window.matchMedia
		&& window.matchMedia( '(prefers-reduced-motion: reduce)' ).matches;

	// Cadência perfeita é a assinatura mais robótica que existe: tudo aqui tem
	// um tico de aleatório.
	var RITMO = {
		leituraBase: 420,
		leituraPorLetra: 6,
		leituraMax: 1100,
		palavraBase: 42,
		palavraJitter: 58,
		aposFrase: 190,
		aposLinha: 130,

		// Segundos de silêncio antes de admitir que está demorando. Abaixo
		// disso, o "digitando" já conta a história sozinho.
		avisoDemora: 8000,
		avisoDemoraLonga: 20000,

		// Prazos da rede. Sem eles, uma requisição que o servidor aceita e não
		// responde deixava a LivIA parada para sempre, com o campo travado.
		//
		// A resposta inteira (sem streaming) pode levar as duas tentativas do
		// servidor (32 s) mais o cache: 60 s cobre com folga. No stream, o
		// servidor manda sinal de vida a cada 4 s — 25 s de silêncio é morte.
		// Nada chegando, nem o enchimento inicial: proxy segurando tudo, e aí
		// a resposta pode vir inteira de uma vez no fim do prazo do servidor.
		prazoSessao: 15000,
		prazoResposta: 60000,
		silencioMax: 25000,
		primeiroSinal: 75000,

		// Quanto tempo na página antes de a LivIA se oferecer.
		convite: 20000
	};

	var MAX_GUARDADAS = 60;

	function esperar( ms ) {
		return new Promise( function ( r ) {
			setTimeout( r, ms );
		} );
	}

	function aleatorio( base, jitter ) {
		return base + Math.random() * jitter;
	}

	function agora() {
		var d = new Date();
		return ( '0' + d.getHours() ).slice( -2 ) + ':' + ( '0' + d.getMinutes() ).slice( -2 );
	}

	// ------------------------------------------------------------ lembrança

	/**
	 * O estado da conversa, por aba.
	 *
	 * sessionStorage e não localStorage de propósito: a conversa morre junto com
	 * a aba. Um briefing preenchido num computador compartilhado não deve deixar
	 * a conversa anterior aparecendo para a próxima pessoa.
	 *
	 * Toda leitura e escrita protegida: em aba anônima, ou com dados de site
	 * bloqueados, o acesso lança em vez de devolver vazio.
	 */
	function Memoria( chave ) {
		function ler() {
			try {
				return JSON.parse( sessionStorage.getItem( chave ) || '{}' ) || {};
			} catch ( e ) {
				return {};
			}
		}

		function gravar( d ) {
			try {
				sessionStorage.setItem( chave, JSON.stringify( d ) );
			} catch ( e ) {
				// Sem lugar para guardar, a conversa simplesmente não sobrevive
				// ao recarregamento. Não é motivo para quebrar o widget.
			}
		}

		return {
			ler: ler,
			campo: function ( nome, valor ) {
				var d = ler();
				if ( arguments.length === 1 ) {
					return d[ nome ];
				}
				d[ nome ] = valor;
				gravar( d );
			},
			anotar: function ( quem, texto, hora ) {
				var d = ler();
				d.falas = ( d.falas || [] ).concat( [ { q: quem, t: texto, h: hora } ] ).slice( -MAX_GUARDADAS );
				gravar( d );
			},
			esquecerToken: function () {
				var d = ler();
				delete d.token;
				delete d.sessao;
				gravar( d );
			}
		};
	}

	// ------------------------------------------------------------- montagem

	var ICONE_CHAT = '<svg class="livia-icone-chat" viewBox="0 0 24 24" aria-hidden="true">'
		+ '<path d="M12 3C6.9 3 2.8 6.5 2.8 10.8c0 2.4 1.3 4.6 3.4 6-.2.8-.7 2-1.5 3 0 0 2.6-.4 4.4-1.7 .9.2 1.9.4 2.9.4 5.1 0 9.2-3.5 9.2-7.7S17.1 3 12 3z"/></svg>';

	var ICONE_X = '<svg class="livia-icone-fechar" viewBox="0 0 24 24" aria-hidden="true" fill="none" '
		+ 'stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M17 7 7 17M7 7l10 10"/></svg>';

	var ICONE_ENVIAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.4 20.4 21.9 12 3.4 3.6 3.4 10.2 15 12 3.4 13.8z"/></svg>';

	// Os ícones de traço são todos desenhados na mesma grade de 24, com traço
	// de 2 e pontas redondas: família única, em vez de cada um de um lugar.
	function traco( caminho, classe ) {
		return '<svg' + ( classe ? ' class="' + classe + '"' : '' ) + ' viewBox="0 0 24 24" aria-hidden="true" focusable="false" '
			+ 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
			+ caminho + '</svg>';
	}

	// O mesmo X em todo lugar, em SVG: o caractere &times; muda de desenho e de
	// peso conforme a fonte do tema, e era um dos detalhes que destoavam.
	var ICONE_FECHAR = traco( '<path d="M18 6 6 18M6 6l12 12"/>' );
	var ICONE_CHECK = traco( '<path d="M20 6 9 17l-5-5"/>' );
	var ICONE_SETA = traco( '<path d="M5 12h14M13 6l6 6-6 6"/>' );
	var ICONE_REPETIR = traco( '<path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/>' );
	var ICONE_ALERTA = traco( '<circle cx="12" cy="12" r="9.5"/><path d="M12 7.5v5.2"/><path d="M12 16.4h.01"/>' );
	var ICONE_GENTE = traco( '<path d="M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20"/><circle cx="10" cy="8" r="3.5"/><path d="M20 20v-1.5a3.5 3.5 0 0 0-2.6-3.4"/><path d="M15.5 4.6a3.5 3.5 0 0 1 0 6.8"/>' );
	var ICONE_UP = traco( '<path d="M7 10v11"/><path d="M15 5.9 14 10h5.8a2 2 0 0 1 1.9 2.6l-2.3 8a2 2 0 0 1-1.9 1.4H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.8a2 2 0 0 0 1.8-1.1L12 2a3.1 3.1 0 0 1 3 3.9z"/>' );
	var ICONE_DOWN = traco( '<path d="M17 14V3"/><path d="M9 18.1 10 14H4.2a2 2 0 0 1-1.9-2.6l2.3-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.8a2 2 0 0 0-1.8 1.1L12 22a3.1 3.1 0 0 1-3-3.9z"/>' );

	/**
	 * O rosto dela: a inicial num disco da cor da marca.
	 *
	 * Um só desenho em todo lugar — cabeçalho, apresentação, convite e ao lado
	 * de cada fala —, mudando só o tamanho. Era a mesma letra em três estilos
	 * diferentes, e é esse tipo de desencontro que faz parecer improvisado.
	 */
	function rosto( inicial, classe, online ) {
		return '<span class="livia-rosto ' + ( classe || '' ) + '" aria-hidden="true">'
			+ '<span class="livia-rosto-letra">' + esc( inicial ) + '</span>'
			+ ( online ? '<i class="livia-online"></i>' : '' )
			+ '</span>';
	}

	function montar( raiz, dados ) {
		var nome = dados.nome || 'LivIA';
		var org = dados.org || '';
		var inicial = nome.trim().charAt( 0 ).toUpperCase() || 'L';
		var rotulo = ( dados.rotulo || '' ).trim();
		var promessas = ( dados.promessas || [] ).filter( function ( p ) {
			return p && String( p ).trim();
		} );

		raiz.className = 'livia-raiz';
		raiz.innerHTML =
			// O véu vem ANTES da janela: mesma pilha, e quem vem depois fica por
			// cima. É ele que escurece a página e recebe o clique de quem quer
			// sair. aria-hidden porque para quem não enxerga ele não existe —
			// quem usa leitor de tela fecha com Esc, não clicando no escuro.
			'<div class="livia-veu" hidden aria-hidden="true"></div>'
			+ '<div class="livia-janela" hidden role="dialog" aria-modal="false" aria-label="Conversa com ' + esc( nome ) + '">'
				+ '<div class="livia-topo">'
					+ rosto( inicial, 'livia-rosto-topo', true )
					+ '<div class="livia-quem">'
						// Nome sozinho na primeira linha, quem ela representa e o
						// estado na segunda: "LivIA · Estúdio" numa linha só
						// disputava a mesma hierarquia e cortava no celular.
						+ '<span class="livia-nome">' + esc( nome ) + '</span>'
						+ '<span class="livia-estado">'
							+ ( org ? esc( org ) + '<span class="livia-sep" aria-hidden="true"></span>' : '' )
							+ esc( dados.estado || 'responde na hora' )
						+ '</span>'
					+ '</div>'
					+ '<button type="button" class="livia-fechar" aria-label="Fechar a conversa">' + ICONE_FECHAR + '</button>'
				+ '</div>'
				+ '<div class="livia-conversa" role="log" aria-live="polite">'
					/**
					 * A apresentação: quem é, para quem trabalha e o que promete.
					 *
					 * É a primeira coisa que a pessoa lê, antes de qualquer fala —
					 * e é o que transforma "um chat" em "a atendente do estúdio,
					 * que responde pelo que a equipe escreveu". Fica no topo da
					 * rolagem: sai de vista quando a conversa cresce, sem ocupar
					 * espaço fixo.
					 */
					+ '<div class="livia-apresentacao">'
						+ rosto( inicial, 'livia-rosto-grande', true )
						+ '<p class="livia-ap-nome">' + esc( nome ) + '</p>'
						+ ( org ? '<p class="livia-ap-org">Tira-dúvidas do briefing · ' + esc( org ) + '</p>' : '' )
						+ ( promessas.length
							? '<ul class="livia-promessas">' + promessas.map( function ( p ) {
								return '<li>' + ICONE_CHECK + '<span>' + esc( p ) + '</span></li>';
							} ).join( '' ) + '</ul>'
							: '' )
					+ '</div>'
				+ '</div>'
				+ '<div class="livia-pe">'
					// As perguntas de partida vivem AQUI, fora da rolagem: numa
					// janela de altura inteira elas ficariam grudadas no topo,
					// longe do campo, e sairiam de vista na primeira resposta.
					// Coladas no campo, estão onde a mão já está.
					+ '<div class="livia-sugestoes-area"></div>'
					+ '<form class="livia-form">'
						+ '<textarea class="livia-campo" rows="1" autocomplete="off" '
							+ 'placeholder="Pergunte do seu jeito mesmo…" aria-label="Sua dúvida"></textarea>'
						+ '<button type="submit" class="livia-enviar" aria-label="Enviar" disabled>' + ICONE_ENVIAR + '</button>'
					+ '</form>'
					+ ( dados.aviso ? '<p class="livia-rodape">' + esc( dados.aviso ) + '</p>' : '' )
				+ '</div>'
			+ '</div>'
			+ '<button type="button" class="livia-bolha" aria-expanded="false" aria-label="Falar com ' + esc( nome ) + '">'
				// O ícone mora num disco próprio, e o pontinho verde no canto
				// dele — como no avatar do cabeçalho. Antes o pontinho flutuava
				// por cima do desenho do balão e parecia um defeito.
				+ '<span class="livia-bolha-icone">' + ICONE_CHAT + ICONE_X
					+ '<span class="livia-presenca" aria-hidden="true"></span>'
				+ '</span>'
				// Um botão redondo só com ícone depende do desenho falar sozinho,
				// e balão significa "chat" para quem já usa chat — não para quem
				// está preenchendo um formulário pela primeira vez.
				//
				// A segunda linha diz QUEM responde e QUANDO. "Dúvidas?"
				// sozinho passava por mais um botão do tema; com "LivIA
				// responde na hora" embaixo, vira uma pessoa à disposição.
				+ ( rotulo
					? '<span class="livia-rotulo-bloco">'
						+ '<span class="livia-rotulo">' + esc( rotulo ) + '</span>'
						+ '<span class="livia-rotulo-sub">' + esc( nome + ' ' + ( dados.estado || 'responde na hora' ) ) + '</span>'
					+ '</span>'
					: '' )
			+ '</button>';

		return {
			raiz: raiz,
			veu: raiz.querySelector( '.livia-veu' ),
			janela: raiz.querySelector( '.livia-janela' ),
			conversa: raiz.querySelector( '.livia-conversa' ),
			form: raiz.querySelector( '.livia-form' ),
			campo: raiz.querySelector( '.livia-campo' ),
			enviar: raiz.querySelector( '.livia-enviar' ),
			bolha: raiz.querySelector( '.livia-bolha' ),
			areaSugestoes: raiz.querySelector( '.livia-sugestoes-area' ),
			fechar: raiz.querySelector( '.livia-fechar' ),
			inicial: inicial,
			nome: nome
		};
	}

	/** Nada aqui vem do cliente, mas texto de configuração vai para o HTML. */
	function esc( s ) {
		return String( s == null ? '' : s ).replace( /[&<>"']/g, function ( c ) {
			return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ c ];
		} );
	}

	// --------------------------------------------------------------- balões

	/**
	 * Escreve texto num balão, quebrando em parágrafos de verdade.
	 *
	 * Uma linha em branco no texto vira um <p> novo. Sem isto, uma resposta de
	 * seis linhas chegava como um bloco corrido — tecnicamente certa e
	 * ilegível num balão de celular.
	 *
	 * Devolve um cursor, porque o streaming precisa continuar escrevendo no
	 * mesmo parágrafo até encontrar a próxima linha em branco.
	 */
	function Escritor( balao ) {
		var p = null;
		var texto = '';

		function novoParagrafo() {
			p = document.createElement( 'p' );
			texto = '';
			balao.appendChild( p );
		}

		return {
			acrescentar: function ( pedaco ) {
				var partes = String( pedaco ).split( /\n{2,}/ );
				for ( var i = 0; i < partes.length; i++ ) {
					if ( i > 0 ) {
						novoParagrafo();
					}
					if ( ! p ) {
						novoParagrafo();
					}
					// O espaço que sobrou da quebra não abre o parágrafo novo.
					texto += i > 0 ? partes[ i ].replace( /^[ \t]+/, '' ) : partes[ i ];
					p.textContent = texto;
				}
			},
			limpar: function () {
				balao.textContent = '';
				p = null;
				texto = '';
			}
		};
	}

	function Tela( ui ) {
		var ultimoQuem = null;
		var ultimaCol = null;

		function rolar() {
			ui.conversa.scrollTop = ui.conversa.scrollHeight;
		}

		/**
		 * Uma fala: avatar (só dela) + coluna com o balão e o horário.
		 *
		 * O avatar alinha pelo TOPO. Alinhado embaixo, como em mensageiro de
		 * mensagem curta, ele fica pendurado no fim de uma resposta de dez
		 * linhas, longe do nome de quem falou.
		 */
		function linha( quem ) {
			var el = document.createElement( 'div' );
			var vira = quem !== ultimoQuem;
			el.className = 'livia-linha livia-de-' + quem + ( vira ? ' livia-vira' : '' );

			if ( quem === 'livia' ) {
				var mini = document.createElement( 'div' );
				// Some quando ela fala duas vezes seguidas, mas continua
				// ocupando o lugar: sem isso os balões dançam na horizontal.
				mini.className = 'livia-mini' + ( vira ? '' : ' livia-oculto' );
				mini.setAttribute( 'aria-hidden', 'true' );
				mini.innerHTML = rosto( ui.inicial, 'livia-rosto-mini' );
				el.appendChild( mini );
			}

			// Só a última fala de um grupo mostra o horário. Um relógio embaixo
			// de cada balão é ruído: ninguém precisa saber que as três falas
			// saíram no mesmo minuto.
			if ( ! vira && ultimaCol ) {
				var antiga = ultimaCol.querySelector( '.livia-hora' );
				if ( antiga ) {
					antiga.remove();
				}
			}

			var col = document.createElement( 'div' );
			col.className = 'livia-col';
			el.appendChild( col );

			ultimoQuem = quem;
			ultimaCol = col;
			ui.conversa.appendChild( el );
			return col;
		}

		function marcarHora( col, hora ) {
			var h = document.createElement( 'span' );
			h.className = 'livia-hora';
			h.textContent = hora || agora();
			col.appendChild( h );
		}

		return {
			rolar: rolar,

			/** Balão pronto, com o texto todo. */
			balao: function ( quem, texto, hora ) {
				var col = linha( quem );
				var b = document.createElement( 'div' );
				b.className = 'livia-balao';
				col.appendChild( b );

				Escritor( b ).acrescentar( texto || '' );

				if ( hora !== false ) {
					marcarHora( col, hora );
				}
				rolar();
				return b;
			},

			/** Balão vazio, para ser preenchido aos poucos pelo Revelador. */
			balaoVazio: function ( quem, hora ) {
				var col = linha( quem );
				var b = document.createElement( 'div' );
				b.className = 'livia-balao';
				col.appendChild( b );
				rolar();

				return {
					balao: b,
					col: col,
					concluir: function () {
						if ( hora !== false ) {
							marcarHora( col, hora );
							rolar();
						}
					},
					remover: function () {
						col.parentNode.remove();
						ultimoQuem = null;
						ultimaCol = null;
					}
				};
			},

			digitando: function () {
				var col = linha( 'livia' );
				var b = document.createElement( 'div' );
				b.className = 'livia-balao livia-digitando';
				b.innerHTML = '<span></span><span></span><span></span>';
				b.setAttribute( 'role', 'status' );
				b.setAttribute( 'aria-label', ui.nome + ' está escrevendo' );
				col.appendChild( b );
				rolar();

				var legenda = null;
				var removido = false;

				return {
					/**
					 * Uma linha embaixo dos pontinhos, quando a espera passa
					 * do normal. Colada neles, e não solta no meio da conversa:
					 * é sobre ESTA resposta, e some junto com ela.
					 */
					legenda: function ( texto ) {
						if ( removido ) {
							return;
						}
						if ( ! legenda ) {
							legenda = document.createElement( 'span' );
							legenda.className = 'livia-legenda';
							legenda.setAttribute( 'role', 'status' );
							col.appendChild( legenda );
						}
						legenda.textContent = texto;
						rolar();
					},
					remover: function () {
						// Idempotente: a falha e o fim normal podem chegar os
						// dois, e o segundo não pode apagar a fala seguinte.
						if ( removido ) {
							return;
						}
						removido = true;
						// Remove a LINHA: só o balão deixaria o avatar órfão.
						col.parentNode.remove();
						ultimoQuem = null;
						ultimaCol = null;
					}
				};
			},

			/**
			 * As perguntas de partida.
			 *
			 * Uma caixa vazia não diz a ninguém o que dá para perguntar. Três
			 * exemplos dizem — e somem no primeiro envio, para não virar
			 * mobília no meio da conversa.
			 */
			sugestoes: function ( lista, aoEscolher ) {
				if ( ! lista || ! lista.length ) {
					return null;
				}

				var caixa = document.createElement( 'div' );
				caixa.className = 'livia-sugestoes';

				caixa.setAttribute( 'role', 'group' );
				caixa.setAttribute( 'aria-label', 'Perguntas que você pode fazer' );

				lista.forEach( function ( texto ) {
					var b = document.createElement( 'button' );
					b.type = 'button';
					b.className = 'livia-sugestao';
					b.innerHTML = '<span></span>' + ICONE_SETA;
					b.firstChild.textContent = texto;
					b.addEventListener( 'click', function () {
						caixa.remove();
						aoEscolher( texto );
					} );
					caixa.appendChild( b );
				} );

				ui.areaSugestoes.appendChild( caixa );
				rolar();
				return caixa;
			},

			/**
			 * "Isso ajudou?" embaixo de uma resposta dela.
			 *
			 * O sinal mais barato que existe: não custa token nem chamada de
			 * API, e responde a única pergunta que latência e contagem de
			 * mensagem não respondem — se ela acertou.
			 *
			 * Discreto de propósito. Dois ícones pequenos, sem texto até o
			 * mouse chegar perto: um bloco de avaliação embaixo de cada
			 * resposta transforma conversa em formulário de pesquisa.
			 */
			opiniao: function ( col, aoVotar ) {
				var caixa = document.createElement( 'div' );
				caixa.className = 'livia-opiniao';

				var obrigado = document.createElement( 'span' );
				obrigado.className = 'livia-obrigado';
				obrigado.setAttribute( 'role', 'status' );

				[
					{ v: 1, r: 'Essa resposta ajudou', i: ICONE_UP },
					{ v: 0, r: 'Essa resposta não ajudou', i: ICONE_DOWN }
				].forEach( function ( op ) {
					var b = document.createElement( 'button' );
					b.type = 'button';
					b.className = 'livia-polegar';
					b.setAttribute( 'aria-label', op.r );
					b.setAttribute( 'title', op.r );
					b.innerHTML = op.i;

					b.addEventListener( 'click', function () {
						if ( caixa.classList.contains( 'livia-votou' ) ) {
							return;
						}
						caixa.classList.add( 'livia-votou' );
						b.classList.add( 'livia-escolhido' );
						obrigado.textContent = op.v ? 'Que bom!' : 'Obrigada por avisar.';
						aoVotar( op.v );
					} );

					caixa.appendChild( b );
				} );

				caixa.appendChild( obrigado );
				col.appendChild( caixa );
				rolar();
				return caixa;
			},

			/**
			 * A resposta não veio — e a pessoa não fica sem saída.
			 *
			 * Na homologação houve quatro falhas de conexão, e em todas a
			 * conversa simplesmente parava: um balão de desculpa e nada para
			 * clicar. Perguntar de novo exigia digitar tudo outra vez.
			 */
			tentar: function ( col, aoTentar, canal ) {
				if ( ! aoTentar && ! canal ) {
					return null;
				}
				var caixa = document.createElement( 'div' );
				caixa.className = 'livia-acoes';
				var acao = null;

				if ( aoTentar ) {
					acao = document.createElement( 'button' );
					acao.type = 'button';
					acao.className = 'livia-tentar';
					acao.innerHTML = ICONE_REPETIR + '<span>Tentar de novo</span>';
					acao.addEventListener( 'click', function () {
						// O aviso sai de cena: a nova tentativa traz os pontinhos
						// de volta, e um botão "Tentando…" morto ficava para trás
						// para sempre, no meio da conversa.
						if ( ! col.querySelector( '.livia-balao:not(.livia-balao-aviso)' ) ) {
							col.parentNode.remove();
							ultimoQuem = null;
							ultimaCol = null;
						} else {
							// Ficou um pedaço de resposta: ele fica, o aviso e o
							// botão saem.
							Array.prototype.forEach.call( col.querySelectorAll( '.livia-balao-aviso' ), function ( a ) {
								a.remove();
							} );
							caixa.remove();
						}
						aoTentar();
					} );
					caixa.appendChild( acao );
				}

				// A saída humana, sempre à vista quando a falha é nossa. "Tente
				// de novo" sozinho é pedir paciência a quem talvez não tenha.
				if ( canal ) {
					var humano = document.createElement( 'p' );
					humano.className = 'livia-humano';
					humano.innerHTML = ICONE_GENTE + '<span></span>';
					humano.lastChild.textContent = 'Prefere falar com uma pessoa? ' + canal;
					caixa.appendChild( humano );
				}

				col.appendChild( caixa );
				rolar();
				return acao;
			},

			/**
			 * Um balão de falha.
			 *
			 * Diferente de uma resposta à primeira vista — um ícone e um fundo
			 * âmbar quase imperceptível —, para ninguém confundir "o sistema
			 * falhou" com "a LivIA disse isto". Mas na mesma voz e no mesmo
			 * lugar da conversa: falha não é motivo para trocar de tom.
			 */
			aviso: function ( texto, col ) {
				col = col || linha( 'livia' );
				var b = document.createElement( 'div' );
				b.className = 'livia-balao livia-balao-aviso';
				b.setAttribute( 'role', 'alert' );
				b.innerHTML = ICONE_ALERTA;
				var corpo = document.createElement( 'div' );
				corpo.className = 'livia-aviso-texto';
				b.appendChild( corpo );
				Escritor( corpo ).acrescentar( texto );
				col.appendChild( b );
				rolar();
				return col;
			},

			esquecerAgrupamento: function () {
				ultimoQuem = null;
				ultimaCol = null;
			}
		};
	}

	// ---------------------------------------------------------------- ritmo

	/**
	 * Revela o texto palavra por palavra, no ritmo de quem digita.
	 *
	 * A fila é alimentada pelo stream e drenada por este laço, então o texto
	 * aparece no ritmo da encenação mesmo quando a API despeja tudo de uma vez
	 * — que é exatamente o caso das respostas de atalho, instantâneas.
	 */
	function Revelador( balao, tela ) {
		var fila = [];
		var rodando = false;
		var cancelado = false;
		var texto = '';
		var escritor = Escritor( balao );

		function pausaDe( pedaco ) {
			if ( semAnimacao ) {
				return 0;
			}
			var ms = aleatorio( RITMO.palavraBase, RITMO.palavraJitter );
			if ( /[.!?…]\s*$/.test( pedaco ) ) {
				ms += RITMO.aposFrase;
			}
			if ( /\n/.test( pedaco ) ) {
				ms += RITMO.aposLinha;
			}
			return ms;
		}

		async function drenar() {
			if ( rodando ) {
				return;
			}
			rodando = true;
			// O cursor piscando no fim do texto é o que diz "ainda estou
			// escrevendo" sem ocupar espaço nenhum na tela.
			balao.classList.add( 'livia-escrevendo' );
			while ( fila.length && ! cancelado ) {
				var pedaco = fila.shift();
				texto += pedaco;
				escritor.acrescentar( pedaco );
				tela.rolar();
				await esperar( pausaDe( pedaco ) );
			}
			rodando = false;
			balao.classList.remove( 'livia-escrevendo' );
		}

		return {
			empurrar: function ( novo ) {
				// Mantém o espaço junto da palavra que ele precede.
				var partes = novo.match( /\s*\S+|\s+/g ) || [];
				fila.push.apply( fila, partes );
				drenar();
			},
			descartar: function () {
				cancelado = true;
				fila.length = 0;
				texto = '';
				escritor.limpar();
			},
			trocarPor: function ( outro ) {
				cancelado = true;
				fila.length = 0;
				texto = outro;
				escritor.limpar();
				escritor.acrescentar( outro );
				tela.rolar();
			},
			texto: function () {
				return texto;
			},
			esvaziar: async function () {
				while ( ( fila.length || rodando ) && ! cancelado ) {
					await esperar( 30 );
				}
			}
		};
	}

	// ------------------------------------------------------------ protocolo

	/**
	 * Falhas: o sistema não conseguiu responder.
	 *
	 * O contrário de uma recusa legítima — limite de perguntas, trava, LivIA
	 * desligada —, que é uma fala dela e sai como fala. Falha sai como aviso,
	 * com o que fazer a seguir.
	 */
	var FALHAS = [
		'rede', 'sem_tempo', 'parou', 'http', 'resposta_vazia',
		'conexao', 'indisponivel', 'sem_texto', 'resposta_ilegivel', 'truncado',
		'cota', 'chave_invalida', 'sem_chave', 'sem_curl', 'modelo_inexistente',
		'muitas_sessoes', 'indisponivel_sessao'
	];

	/**
	 * Falhas em que repetir a mesma pergunta faz sentido.
	 *
	 * Limite de ritmo e disjuntor ficam de fora: ali repetir só piora, e um
	 * botão de "tentar de novo" que não resolve nada é pior do que não ter
	 * botão — ensina a pessoa a não confiar nele.
	 */
	var REPETIVEIS = [
		'rede', 'sem_tempo', 'parou', 'http', 'resposta_vazia',
		'conexao', 'indisponivel', 'sem_texto', 'resposta_ilegivel', 'truncado', 'cota'
	];

	function ehFalha( codigo ) {
		return FALHAS.indexOf( codigo ) >= 0;
	}

	function valeRepetir( codigo ) {
		return REPETIVEIS.indexOf( codigo ) >= 0;
	}

	function Falha( codigo, texto ) {
		var e = new Error( codigo );
		e.codigo = codigo;
		e.texto = texto || '';
		return e;
	}

	/**
	 * O que dizer quando a falha é do lado de cá — sem servidor para dar a
	 * frase.
	 *
	 * Cada uma diz o que aconteceu e o que fazer. "Não consegui responder
	 * agora" para tudo era o "parou sem explicação" do relato: a pessoa não
	 * sabia se era a internet dela, se tinha perguntado errado ou se devia
	 * desistir.
	 */
	function textoDaFalha( codigo ) {
		if ( typeof navigator !== 'undefined' && false === navigator.onLine ) {
			return 'Sua internet parece ter caído.\n\nQuando ela voltar, é só tentar de novo — sua pergunta continua aqui.';
		}
		switch ( codigo ) {
			case 'sem_tempo':
				return 'Estou demorando mais do que deveria para responder.\n\nTente de novo — normalmente vai na segunda.';
			case 'parou':
				return 'A conexão caiu antes de eu terminar a resposta.\n\nTente de novo que eu respondo por completo.';
			case 'resposta_vazia':
				return 'Não consegui montar uma resposta para essa pergunta.\n\nTente de novo, ou pergunte de outro jeito.';
			case 'rede':
				return 'Não consegui falar com o servidor agora.\n\nCostuma ser uma instabilidade rápida — tente de novo em instantes.';
			default:
				return 'Tive um problema do meu lado para responder.\n\nTente de novo em instantes.';
		}
	}

	function Conversa( ui, tela, memoria, pagina ) {
		var token = memoria.campo( 'token' ) || null;

		/**
		 * Um POST com prazo.
		 *
		 * Sem prazo, uma requisição que o servidor aceita e não responde fica
		 * pendurada para sempre — e com ela o campo de texto, travado em
		 * "ocupado". Era um dos jeitos de a LivIA simplesmente parar.
		 *
		 * O prazo vale até chegarem os cabeçalhos. Daí em diante, quem vigia
		 * um stream é o leitor, por silêncio.
		 */
		async function pedir( rota, corpo, prazo ) {
			var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
			var relogio = ctrl ? setTimeout( function () {
				ctrl.abort();
			}, prazo ) : null;
			try {
				return await fetch( cfg.api + rota, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify( corpo ),
					signal: ctrl ? ctrl.signal : undefined
				} );
			} catch ( e ) {
				throw Falha( ctrl && ctrl.signal.aborted ? 'sem_tempo' : 'rede' );
			} finally {
				clearTimeout( relogio );
			}
		}

		/** Página de erro do servidor ou do proxy (HTML) não é JSON. */
		async function lerJson( resp ) {
			try {
				return await resp.json();
			} catch ( e ) {
				throw Falha( 'http' );
			}
		}

		async function abrirSessao() {
			// O servidor deriva título e endereço a partir do ID — daqui vai só
			// o ID e o rótulo do formulário, os dois postos pelo shortcode.
			var r = await pedir( 'sessao', { pagina_id: pagina.id, formulario: pagina.formulario }, RITMO.prazoSessao );
			var d = await lerJson( r );
			if ( ! d.token ) {
				if ( false === d.disponivel ) {
					throw Falha( 'indisponivel_sessao', 'No momento não estou conseguindo atender por aqui.' );
				}
				throw Falha( d.erro || 'http', d.resposta || '' );
			}
			token = d.token;
			memoria.campo( 'token', d.token );
			memoria.campo( 'sessao', d.sessao );
			return d;
		}

		function tokenVencido( erro ) {
			return 'token_expirado' === erro || 'token_invalido' === erro;
		}

		function derrubarToken( erro ) {
			if ( tokenVencido( erro ) ) {
				token = null;
				memoria.esquecerToken();
			}
		}

		/** Quebra o corpo SSE em quadros, sem supor que um pedaço traz um quadro. */
		function quadros( buffer, aoQuadro ) {
			var i;
			while ( ( i = buffer.indexOf( '\n\n' ) ) >= 0 ) {
				aoQuadro( buffer.slice( 0, i ) );
				buffer = buffer.slice( i + 2 );
			}
			return buffer;
		}

		function lerQuadro( bruto ) {
			var evento = '';
			var dados = '';
			bruto.split( /\r?\n/ ).forEach( function ( linha ) {
				if ( linha.indexOf( 'event:' ) === 0 ) {
					evento = linha.slice( 6 ).trim();
				} else if ( linha.indexOf( 'data:' ) === 0 ) {
					dados += linha.slice( 5 ).trim();
				}
			} );
			// Comentário (": ping", o enchimento inicial): sinal de vida, não
			// evento.
			if ( ! evento ) {
				return null;
			}
			try {
				return { evento: evento, dados: dados ? JSON.parse( dados ) : {} };
			} catch ( e ) {
				return null;
			}
		}

		/**
		 * A espera, encenada.
		 *
		 * Além dos pontinhos, uma linha embaixo deles quando passa do normal.
		 * Silêncio longo num chat é indistinguível de travamento — e foi assim
		 * que a demora apareceu no relato de homologação. A segunda linha
		 * existe porque, sem ela, a primeira ficava ali parada e voltava a
		 * parecer travamento.
		 */
		function Espera() {
			var aviso = tela.digitando();
			var primeiro = setTimeout( function () {
				aviso.legenda( 'Conferindo nas orientações da equipe…' );
			}, RITMO.avisoDemora );
			var segundo = setTimeout( function () {
				aviso.legenda( 'Está levando um pouco mais que o normal, mas continuo aqui.' );
			}, RITMO.avisoDemoraLonga );

			return {
				encerrar: function () {
					clearTimeout( primeiro );
					clearTimeout( segundo );
					aviso.remover();
				}
			};
		}

		/** A pausa de quem termina de ler antes de começar a responder. */
		function leituraDe( pergunta ) {
			return Math.min(
				RITMO.leituraMax,
				RITMO.leituraBase + pergunta.length * RITMO.leituraPorLetra
			);
		}

		async function comRitmo( espera, leitura, comecou ) {
			var passou = Date.now() - comecou;
			if ( passou < leitura && ! semAnimacao ) {
				await esperar( leitura - passou );
			}
			espera.encerrar();
		}

		/** O canal humano, se a frase já não o traz. */
		function canalPara( texto ) {
			var canal = String( cfg.canal || '' ).trim();
			return canal && String( texto || '' ).indexOf( canal ) < 0 ? canal : '';
		}

		/** Uma falha na tela: o aviso, o botão quando adianta, a saída humana. */
		function mostrarFalha( codigo, texto, repetir, col ) {
			texto = texto || textoDaFalha( codigo );
			col = tela.aviso( texto, col );
			tela.tentar( col, valeRepetir( codigo ) ? repetir : null, canalPara( texto ) );
		}

		/** Um balão que se escreve sozinho, e que grava no fim. */
		async function escrever( texto, marcas ) {
			marcas = marcas || {};

			// Falha não vira fala, nem vai para a lembrança: recarregada a
			// página, um "a conexão caiu" fora de contexto só confundiria.
			if ( marcas.erro && ehFalha( marcas.erro ) ) {
				mostrarFalha( marcas.erro, texto, marcas.repetir );
				return;
			}

			if ( ! texto ) {
				mostrarFalha( 'resposta_vazia', '', marcas.repetir );
				return;
			}

			var vaga = tela.balaoVazio( 'livia', agora() );
			var rev = Revelador( vaga.balao, tela );
			rev.empurrar( texto );
			await rev.esvaziar();
			vaga.concluir();
			memoria.anotar( 'livia', texto, agora() );
			fechar( vaga.col, marcas );
		}

		/**
		 * O que vai embaixo de uma resposta: o polegar.
		 *
		 * Nunca em recusa nem em falha. Pedir opinião sobre uma falha de
		 * conexão é pedir opinião sobre o nosso próprio erro.
		 */
		function fechar( col, marcas ) {
			if ( marcas.erro || ! marcas.turno ) {
				return;
			}
			tela.opiniao( col, function ( util ) {
				votar( marcas.turno, util );
			} );
		}

		/** Fogo e esquece: a opinião não pode atrapalhar a conversa. */
		function votar( turno, util ) {
			try {
				fetch( cfg.api + 'opiniao', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify( { token: token, turno: turno, util: util } ),
					keepalive: true
				} ).catch( function () {} );
			} catch ( e ) {
				// A pessoa já viu o "obrigada". Falhar isso na cara dela seria
				// trocar a conversa pelo nosso relatório.
			}
		}

		/** Caminho inteiro: uma requisição, uma resposta, sem streaming. */
		async function inteiro( pergunta, espera, leitura, comecou, repetir, renovou ) {
			if ( ! token ) {
				await abrirSessao();
			}
			var r = await pedir( 'mensagem', { token: token, pergunta: pergunta }, RITMO.prazoResposta );
			var d = await lerJson( r );

			// Conversa vencida (aba aberta há horas): renova e repete, sem
			// incomodar ninguém. Nada foi gerado, então não custa cota.
			if ( tokenVencido( d.erro ) && ! renovou ) {
				derrubarToken( d.erro );
				return inteiro( pergunta, espera, leitura, comecou, repetir, true );
			}

			await comRitmo( espera, leitura, comecou );
			derrubarToken( d.erro );
			await escrever( d.resposta || '', { turno: d.turno, erro: d.erro, repetir: repetir } );
		}

		async function perguntar( pergunta, repetir ) {
			var espera = Espera();
			try {
				await responder( pergunta, repetir, espera, false );
			} finally {
				// Rede de segurança: aconteça o que acontecer, os pontinhos
				// saem. Antes, uma exceção no meio os deixava na tela para
				// sempre, embaixo da mensagem de erro.
				espera.encerrar();
			}
		}

		async function responder( pergunta, repetir, espera, renovou ) {
			if ( ! token ) {
				await abrirSessao();
			}

			var leitura = leituraDe( pergunta );
			var comecou = Date.now();

			if ( semStreaming ) {
				return inteiro( pergunta, espera, leitura, comecou, repetir, renovou );
			}

			var resp;
			try {
				resp = await pedir( 'conversa', { token: token, pergunta: pergunta }, RITMO.prazoResposta );
			} catch ( e ) {
				// Nem chegou a responder: nada foi gerado, repetir pelo caminho
				// inteiro não custa cota. Sem internet, não adianta tentar.
				if ( 'rede' === e.codigo && false !== navigator.onLine ) {
					return inteiro( pergunta, espera, leitura, comecou, repetir, renovou );
				}
				throw e;
			}

			var tipo = ( resp.headers.get( 'content-type' ) || '' ).toLowerCase();

			// Saída antecipada legítima — atalho, token vencido, limite,
			// disjuntor, desligada: vem JSON, e é revelado no mesmo ritmo.
			if ( tipo.indexOf( 'application/json' ) >= 0 ) {
				var d = await lerJson( resp );
				if ( tokenVencido( d.erro ) && ! renovou ) {
					derrubarToken( d.erro );
					return responder( pergunta, repetir, espera, true );
				}
				await comRitmo( espera, leitura, comecou );
				derrubarToken( d.erro );
				return escrever( d.resposta || '', { turno: d.turno, erro: d.erro, repetir: repetir } );
			}

			// Não veio SSE nem JSON: algum proxy ou o próprio servidor respondeu
			// outra coisa. O handler do WordPress provavelmente nem rodou.
			if ( tipo.indexOf( 'text/event-stream' ) < 0 || ! resp.body || ! resp.body.getReader ) {
				semStreaming = true;
				return inteiro( pergunta, espera, leitura, comecou, repetir, renovou );
			}

			var leitor = resp.body.getReader();
			// stream:true monta caractere UTF-8 partido entre dois pedaços da rede.
			var dec = new TextDecoder( 'utf-8' );
			var buffer = '';
			var encerrado = false;
			var recebeu = false;
			var vivo = false;
			var falha = null;
			var marcas = { repetir: repetir };
			var vaga = null;
			var rev = null;

			// Os pontinhos ficam até a primeira palavra chegar. Abrir o balão
			// antes deixava um balão vazio na tela — e, se nada viesse, vazio
			// para sempre.
			async function abrirBalao() {
				if ( vaga ) {
					return;
				}
				await comRitmo( espera, leitura, comecou );
				vaga = tela.balaoVazio( 'livia', agora() );
				rev = Revelador( vaga.balao, tela );
			}

			/**
			 * Uma leitura do stream, com prazo.
			 *
			 * O servidor manda sinal de vida a cada poucos segundos enquanto o
			 * modelo pensa, e o texto flui enquanto ele escreve. Silêncio
			 * maior que isso é conexão morta — que antes deixava a LivIA
			 * parada para sempre, com o campo de texto travado.
			 */
			function lerComPrazo() {
				var prazo = vivo ? RITMO.silencioMax : RITMO.primeiroSinal;
				return new Promise( function ( ok, nao ) {
					var t = setTimeout( function () {
						nao( Falha( 'sem_tempo' ) );
					}, prazo );
					leitor.read().then( function ( p ) {
						clearTimeout( t );
						ok( p );
					}, function () {
						clearTimeout( t );
						nao( Falha( 'parou' ) );
					} );
				} );
			}

			try {
				while ( ! encerrado ) {
					var passo = await lerComPrazo();
					if ( passo.done ) {
						break;
					}
					vivo = true;
					buffer += dec.decode( passo.value, { stream: true } );

					var lote = [];
					buffer = quadros( buffer, function ( bruto ) {
						var q = lerQuadro( bruto );
						if ( q ) {
							lote.push( q );
						}
					} );

					for ( var i = 0; i < lote.length && ! encerrado; i++ ) {
						var q = lote[ i ];
						if ( q.evento === 'pedaco' ) {
							recebeu = true;
							await abrirBalao();
							rev.empurrar( q.dados.t || '' );
						} else if ( q.evento === 'fim' ) {
							recebeu = true;
							marcas.turno = q.dados.turno;
							encerrado = true;
						} else if ( q.evento === 'bloqueada' || q.evento === 'erro' ) {
							recebeu = true;
							marcas.erro = q.dados.erro || 'bloqueada';
							marcas.texto = q.dados.resposta || '';
							derrubarToken( q.dados.erro );
							encerrado = true;
						}
					}
				}
			} catch ( e ) {
				falha = e && e.codigo ? e : Falha( 'parou' );
			}

			if ( ! encerrado ) {
				try {
					leitor.cancel();
				} catch ( e ) {
					// Já fechado: nada a cancelar.
				}
			}

			// Abriu como SSE e fechou sem um evento sequer — proxy engolindo o
			// corpo. Vale uma tentativa pelo caminho inteiro, e daqui em diante
			// nem tentamos streaming de novo nesta página.
			if ( ! recebeu && ! falha ) {
				semStreaming = true;
				return inteiro( pergunta, espera, 0, Date.now(), repetir, renovou );
			}

			// Nenhuma palavra chegou: a falha vai inteira para quem chamou.
			if ( ! recebeu ) {
				throw falha;
			}

			if ( rev ) {
				await rev.esvaziar();
			}

			// O servidor encerrou com recusa ou falha.
			if ( marcas.erro ) {
				if ( ! vaga ) {
					await comRitmo( espera, leitura, comecou );
					return escrever( marcas.texto, marcas );
				}
				if ( ehFalha( marcas.erro ) ) {
					// Falha no meio: o parcial sai e o aviso entra no lugar.
					vaga.remover();
					return mostrarFalha( marcas.erro, marcas.texto, repetir );
				}
				// A trava barrou no meio: o texto seguro substitui o parcial.
				rev.trocarPor( marcas.texto );
				vaga.concluir();
				memoria.anotar( 'livia', marcas.texto, agora() );
				return;
			}

			var texto = rev ? rev.texto() : '';

			// Terminou "certo", mas sem nada dito.
			if ( ! texto.trim() ) {
				if ( vaga ) {
					vaga.remover();
				}
				espera.encerrar();
				return mostrarFalha( falha ? falha.codigo : 'resposta_vazia', '', repetir );
			}

			vaga.concluir();
			memoria.anotar( 'livia', texto, agora() );

			// A conexão caiu no meio: fica o que chegou, mas a resposta está
			// pela metade. Quem está lendo merece saber — e o botão.
			if ( ! encerrado ) {
				return mostrarFalha( 'parou', '', repetir, vaga.col );
			}

			fechar( vaga.col, marcas );
		}

		return {
			perguntar: perguntar,
			falha: function ( err, repetir ) {
				var codigo = ( err && err.codigo ) || 'rede';
				mostrarFalha( codigo, ( err && err.texto ) || '', repetir );
			}
		};
	}

	// ------------------------------------------------------------- abertura

	function iniciar( raiz ) {
		/**
		 * O widget muda de lugar no documento antes de qualquer outra coisa.
		 *
		 * Ele entra por shortcode, então nasce onde o editor o colocou: dentro
		 * de um container do tema. Lá ele herda o que aquele container impõe —
		 * no Elementor, uma regra de carregamento preguiçoso que apaga
		 * `background-image` com !important em TODO descendente, e que deixava
		 * o cabeçalho do painel transparente. Pior: basta um ancestral com
		 * `transform` ou `filter` para `position: fixed` passar a se medir por
		 * ele, e o painel de altura inteira desandar.
		 *
		 * Filho direto do <body>, nada disso o alcança.
		 */
		if ( raiz.parentNode !== document.body ) {
			document.body.appendChild( raiz );
		}

		var pagina = {
			id: parseInt( raiz.getAttribute( 'data-pagina' ), 10 ) || 0,
			formulario: raiz.getAttribute( 'data-formulario' ) || ''
		};

		var ui = montar( raiz, {
			nome: cfg.nome,
			org: cfg.org,
			estado: cfg.estado,
			rotulo: cfg.rotulo,
			aviso: cfg.aviso,
			promessas: cfg.promessas
		} );

		if ( cfg.cor ) {
			raiz.style.setProperty( '--livia-cor', cfg.cor );
		}

		var memoria = Memoria( 'livia:' + ( cfg.api || '' ) );
		var tela = Tela( ui );
		var conversa = Conversa( ui, tela, memoria, pagina );
		var ocupado = false;
		var convite = null;
		var relogioConvite = null;
		var sugestoes = null;
		var saudacao = null; // a primeira fala, enquanto ainda está sendo escrita
		var perguntasFeitas = 0;
		var propostasFeitas = false;
		var jaPerguntadas = {};

		// ----------------------------------------------------- abrir/fechar

		function abrir( focar ) {
			sumirConvite( true );
			// Achou o botão: o chamado cumpriu o papel e não volta nesta aba.
			raiz.classList.remove( 'livia-chamando' );
			memoria.campo( 'achou', true );
			ui.veu.hidden = false;
			ui.janela.hidden = false;
			raiz.classList.add( 'livia-aberta' );
			ui.bolha.setAttribute( 'aria-expanded', 'true' );
			memoria.campo( 'aberta', true );

			if ( ! memoria.campo( 'saudou' ) ) {
				memoria.campo( 'saudou', true );
				apresentar();
			}

			// Só agora o campo tem tamanho para ser medido: escondido, ele
			// devolve zero, e o zero virava uma linha de altura nenhuma que só
			// o primeiro caractere digitado consertava.
			ajustarAltura();
			tela.rolar();
			if ( focar !== false ) {
				ui.campo.focus();
			}
		}

		function fechar() {
			ui.veu.hidden = true;
			ui.janela.hidden = true;
			raiz.classList.remove( 'livia-aberta' );
			ui.bolha.setAttribute( 'aria-expanded', 'false' );
			memoria.campo( 'aberta', false );
			ui.bolha.focus();
		}

		function alternar() {
			if ( ui.janela.hidden ) {
				abrir();
			} else {
				fechar();
			}
		}

		/**
		 * A primeira fala.
		 *
		 * Escrita com o mesmo ritmo das outras, e não despejada pronta: é o
		 * primeiro sinal de que tem alguém do outro lado, e é barato.
		 */
		async function apresentar() {
			var texto = cfg.saudacao || 'Oi! Tô aqui pra ajudar com o briefing. Travou em alguma parte?';
			var espera = tela.digitando();
			var vaga = null;
			var rev = null;
			var pronta = false;

			// Idempotente: termina pelo caminho normal ou atropelada pelo
			// cliente, mas anota a fala uma vez só.
			function concluir() {
				if ( pronta ) {
					return;
				}
				pronta = true;
				saudacao = null;
				vaga.concluir();
				memoria.anotar( 'livia', texto, agora() );
			}

			// Quem escreve antes de a saudação terminar não espera por ela: a
			// fala termina na hora, no lugar dela. Sem isto, o balão do cliente
			// entrava ANTES do "Oi!" — o balão da saudação só nasce depois da
			// pausa de digitação —, e as sugestões apareciam depois da pergunta,
			// quando já não serviam para nada.
			saudacao = {
				atropelar: function () {
					if ( ! vaga ) {
						espera.remover();
						vaga = tela.balaoVazio( 'livia', agora() );
						rev = Revelador( vaga.balao, tela );
					}
					rev.trocarPor( texto );
					concluir();
				}
			};

			await esperar( semAnimacao ? 0 : aleatorio( 500, 500 ) );
			if ( pronta ) {
				return;
			}
			espera.remover();

			vaga = tela.balaoVazio( 'livia', agora() );
			rev = Revelador( vaga.balao, tela );
			rev.empurrar( texto );
			await rev.esvaziar();
			if ( pronta ) {
				return;
			}
			concluir();

			// Uma caixa de texto vazia não diz a ninguém o que dá para
			// perguntar. Três exemplos dizem — e somem no primeiro envio.
			sugestoes = tela.sugestoes( cfg.sugestoes, function ( escolhida ) {
				sugestoes = null;
				enviar( escolhida );
			} );
		}

		// -------------------------------------------------------- o convite

		function mostrarConvite() {
			if ( convite || ! ui.janela.hidden || memoria.campo( 'conviteVisto' ) ) {
				return;
			}

			// Um recado assinado, e não uma caixa de texto solta: o rosto e o
			// nome dela em cima dizem quem está oferecendo ajuda — e de quem.
			convite = document.createElement( 'div' );
			convite.className = 'livia-convite';
			convite.setAttribute( 'role', 'status' );
			convite.innerHTML = '<button type="button" class="livia-convite-x" aria-label="Dispensar">' + ICONE_FECHAR + '</button>'
				+ '<div class="livia-convite-quem">' + rosto( ui.inicial, 'livia-rosto-mini', true )
					+ '<span><b></b><small></small></span>'
				+ '</div>'
				+ '<p class="livia-convite-texto"></p>';
			convite.querySelector( 'b' ).textContent = ui.nome;
			convite.querySelector( 'small' ).textContent = cfg.org || '';
			convite.querySelector( '.livia-convite-texto' ).textContent =
				cfg.convite || 'Travou em alguma parte? Me chama que eu te explico.';

			convite.addEventListener( 'click', function ( e ) {
				if ( e.target.closest( '.livia-convite-x' ) ) {
					e.stopPropagation();
					sumirConvite( true );
					return;
				}
				abrir();
			} );

			raiz.appendChild( convite );
			chamar();

			// Ignorado, some sozinho — e não volta. Insistir é o que faz as
			// pessoas fecharem o chat antes de ler.
			setTimeout( function () {
				sumirConvite( true );
			}, 14000 );
		}

		function sumirConvite( definitivo ) {
			clearTimeout( relogioConvite );
			if ( convite ) {
				convite.remove();
				convite = null;
			}
			if ( definitivo ) {
				memoria.campo( 'conviteVisto', true );
			}
		}

		// ------------------------------------------------------ restauração

		function restaurar() {
			var falas = memoria.campo( 'falas' ) || [];
			falas.forEach( function ( f ) {
				tela.balao( f.q, f.t, f.h );
			} );
			if ( falas.length ) {
				tela.esquecerAgrupamento();
			}
			if ( memoria.campo( 'aberta' ) ) {
				abrir( false );
			}
		}

		// ------------------------------------------------------------ envio

		var ALTURA_MAX = 104;

		/**
		 * O campo cresce com o texto, até um teto.
		 *
		 * A rolagem só é ligada depois do teto. Com `overflow-y: auto` fixo, o
		 * navegador desenha as setinhas de rolagem dentro do campo de uma linha
		 * antes mesmo de existir o que rolar.
		 */
		function ajustarAltura() {
			// Campo escondido não tem o que medir. Sem esta saída, a chamada da
			// partida — que roda com a janela fechada — gravava `height: 0px`
			// no estilo do elemento e o campo abria achatado.
			if ( ui.janela.hidden ) {
				return;
			}
			ui.campo.style.height = 'auto';
			var alto = Math.min( ALTURA_MAX, ui.campo.scrollHeight );
			ui.campo.style.height = alto + 'px';
			ui.campo.style.overflowY = ui.campo.scrollHeight > ALTURA_MAX ? 'auto' : 'hidden';
		}

		/** O botão só fica aceso quando há o que mandar. */
		function ajustarBotao() {
			ui.enviar.disabled = ocupado || '' === ui.campo.value.trim();
		}

		/**
		 * Depois da primeira resposta, o que sobrou dos exemplos.
		 *
		 * Só uma vez, e só o que a pessoa ainda não perguntou. Repetir os
		 * mesmos botões embaixo de toda resposta os transformaria em mobília —
		 * e sugestão que vira mobília deixa de ser lida.
		 *
		 * Não são continuações do assunto: para isso seria preciso perguntar ao
		 * modelo o que sugerir, e uma chamada de API por resposta é exatamente
		 * o que a fase anterior passou o tempo inteiro cortando.
		 */
		function proporRestantes() {
			if ( propostasFeitas || perguntasFeitas !== 1 || sugestoes ) {
				return;
			}

			// A primeira pergunta falhou: o que importa agora é o "Tentar de
			// novo", e outras perguntas embaixo dele só disputariam o olhar.
			var ultima = ui.conversa.lastElementChild;
			if ( ultima && ultima.querySelector( '.livia-balao-aviso' ) ) {
				return;
			}
			propostasFeitas = true;

			var sobraram = ( cfg.sugestoes || [] ).filter( function ( s ) {
				return ! jaPerguntadas[ s.toLowerCase().trim() ];
			} ).slice( 0, 2 );

			sugestoes = tela.sugestoes( sobraram, function ( escolhida ) {
				sugestoes = null;
				enviar( escolhida );
			} );
		}

		async function enviar( texto ) {
			var pergunta = ( texto || ui.campo.value ).trim();
			if ( ! pergunta || ocupado ) {
				return;
			}

			ocupado = true;

			if ( ! texto ) {
				ui.campo.value = '';
				ajustarAltura();
			}
			ajustarBotao();

			// A saudação vem antes da pergunta, sempre.
			if ( saudacao ) {
				saudacao.atropelar();
			}

			// A pessoa já sabe o que perguntar: os exemplos cumpriram o papel.
			if ( sugestoes ) {
				sugestoes.remove();
				sugestoes = null;
			}

			var hora = agora();
			tela.balao( 'cliente', pergunta, hora );
			memoria.anotar( 'cliente', pergunta, hora );
			jaPerguntadas[ pergunta.toLowerCase() ] = true;
			++perguntasFeitas;

			// Repetir é reenviar a MESMA pergunta, sem um segundo balão dela:
			// a primeira continua na tela, e um eco embaixo dela pareceria que
			// a pessoa perguntou duas vezes.
			function repetir() {
				reenviar( pergunta );
			}

			try {
				await conversa.perguntar( pergunta, repetir );
			} catch ( err ) {
				conversa.falha( err, repetir );
			}

			ocupado = false;
			ajustarBotao();
			ui.campo.focus();
			proporRestantes();
		}

		/** Mesma pergunta, sem repetir o balão do cliente. */
		async function reenviar( pergunta ) {
			if ( ocupado ) {
				return;
			}
			ocupado = true;
			ajustarBotao();

			function repetir() {
				reenviar( pergunta );
			}

			try {
				await conversa.perguntar( pergunta, repetir );
			} catch ( err ) {
				conversa.falha( err, repetir );
			}

			ocupado = false;
			ajustarBotao();
			ui.campo.focus();
		}

		// ------------------------------------------------------------ laços

		ui.bolha.addEventListener( 'click', alternar );
		ui.fechar.addEventListener( 'click', fechar );

		// Clicou fora, fechou. O véu cobre a tela inteira menos o painel, então
		// "fora" é exatamente ele — não é preciso ouvir o documento todo nem
		// adivinhar se o clique foi dentro ou fora comparando coordenadas.
		ui.veu.addEventListener( 'click', fechar );

		ui.form.addEventListener( 'submit', function ( e ) {
			e.preventDefault();
			enviar();
		} );

		ui.campo.addEventListener( 'input', function () {
			ajustarAltura();
			ajustarBotao();
		} );

		ui.campo.addEventListener( 'keydown', function ( e ) {
			// Enter manda, Shift+Enter pula linha — a convenção de todo chat.
			if ( 'Enter' === e.key && ! e.shiftKey ) {
				e.preventDefault();
				enviar();
			}
		} );

		raiz.addEventListener( 'keydown', function ( e ) {
			if ( 'Escape' === e.key && ! ui.janela.hidden ) {
				fechar();
			}
		} );

		/**
		 * O chamado: ondas que saem do botão, poucas vezes.
		 *
		 * Na página do briefing o olho está no formulário, e um botão parado no
		 * canto vira parte da moldura — os clientes passavam por ele sem ver.
		 * Movimento na visão periférica é o que o olho não ignora. Mas três
		 * ondas e para: piscando para sempre, ele vira propaganda, e quem está
		 * concentrado preenchendo aprende a odiar o canto da tela. Volta uma
		 * vez, junto com o convite, e nunca depois de a pessoa ter aberto.
		 */
		function chamar() {
			if ( semAnimacao || memoria.campo( 'achou' ) || ! ui.janela.hidden ) {
				return;
			}
			raiz.classList.remove( 'livia-chamando' );
			void raiz.offsetWidth; // reinicia a animação do zero
			raiz.classList.add( 'livia-chamando' );
		}

		restaurar();
		chamar();
		ajustarAltura();
		ajustarBotao();

		if ( ui.janela.hidden && ! memoria.campo( 'conviteVisto' ) ) {
			relogioConvite = setTimeout( mostrarConvite, RITMO.convite );
		}
	}

	function ligar() {
		Array.prototype.forEach.call( document.querySelectorAll( '[data-livia]' ), iniciar );
	}

	if ( 'loading' === document.readyState ) {
		document.addEventListener( 'DOMContentLoaded', ligar );
	} else {
		ligar();
	}
}() );
