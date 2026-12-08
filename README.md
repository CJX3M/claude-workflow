# story-workflow

Plugin de Claude Code con los agentes y la skill que uso para implementar historias de Azure DevOps en tres repos (backend, frontend y Azure Functions).

## Contenido

| Tipo | Nombre | Qué hace |
|---|---|---|
| Skill | `implement-story` | Orquesta el flujo completo: plan → aprobación → ramas → código → pruebas → revisión → PRs |
| Agente | `story-planner` | Lee la historia y escribe el plan de implementación para revisión humana |
| Agente | `git-manager` | Sincroniza la rama base, crea ramas (y `-db`), hace push y abre PRs |
| Agente | `backend-developer` | Implementa pasos del plan en backend y Azure Functions |
| Agente | `frontend-developer` | Implementa pasos del plan en el frontend |
| Agente | `test-engineer` | Crea y ajusta pruebas unitarias y verifica que corran |
| Agente | `code-reviewer` | Revisa todo contra el plan y los estándares (solo lectura) |

## Candados (hook de git)

Las reglas de los agentes ("nunca push a la rama base", "nunca force-push") son instrucciones en texto. Para que no dependan de que el modelo las obedezca, `hooks/hooks.json` registra un hook `PreToolUse` que revisa cada comando de git antes de ejecutarse (`hooks/guard-git.js`, solo requiere `node`):

| Comando | Resultado |
|---|---|
| `git push` a una rama protegida (`develop`, `development`), incluido `HEAD:develop`, `--delete develop`, `--all`, `--mirror` o un push sin destino estando en esa rama | **Bloqueado** |
| `git push --force` / `--force-with-lease` / `+refspec` | Pide confirmación |
| `git commit`, `merge`, `cherry-pick`, `revert` estando en una rama protegida (el `merge --ff-only` de sincronización sí pasa) | Pide confirmación |
| `git reset --hard`, `git clean -f`, `git stash`, `git branch -D` | Pide confirmación |

Variables de entorno:

- `STORY_WORKFLOW_PROTECTED_BRANCHES` — lista separada por comas; por defecto `develop,development`.
- `STORY_WORKFLOW_GUARD=off` — desactiva el candado en esa sesión.

Límites: es una red de seguridad contra errores del agente, no un sandbox. Interpreta comandos `git` escritos tal cual (también encadenados con `&&`, `;`, `|`); no ve a través de scripts o alias, y valida la rama que está activa al iniciar el comando. El hook aplica a toda la sesión mientras el plugin esté habilitado, no solo durante `implement-story`.

Además, `story-planner` y `git-manager` no pueden usar `Edit`. Ambos conservan `Write` porque guardan el plan y el archivo de convenciones.

## Reglas del flujo

- Un script de base de datos nunca se publica sin revisión: `code-reviewer` aprueba la rama `-db` antes de que `git-manager` la suba y abra su PR.
- Tope de reintentos: máximo 2 rondas de corrección por paso; después el flujo se detiene y consulta al usuario.

## Instalación

Dentro de Claude Code:

```
/plugin marketplace add <url-del-repo>
/plugin install story-workflow@story-workflow-marketplace
```

Para probarlo sin instalar, desde una copia local:

```
claude --plugin-dir <ruta-a-este-repo>
```

## Uso

```
/story-workflow:implement-story <numeroDeHistoria>
```

## Datos locales (no están en el repo)

Los agentes leen y escriben en `~/.claude/story-plans/`, que vive solo en tu máquina:

- `azure-devops.md` — organización y proyecto de Azure DevOps (se pregunta la primera vez)
- `branch-conventions.md` — estándar de nombres de ramas y commits (se confirma la primera vez)
- `<id>-plan.md` — el plan de cada historia

## Requisitos

- MCP de Azure DevOps, o `az` con la extensión `azure-devops`, para leer historias y abrir PRs
- `dotnet` y `node` según el repo que se toque
