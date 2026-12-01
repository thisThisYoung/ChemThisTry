import { useState } from 'react'
import { FilePlus, Rocket, X } from 'lucide-react'
import { useT } from '../i18n'
import {
  createBlankProject,
  createTemplateProject,
  createSketcherProject,
  createMoleculerProject,
  createCanvasProject,
  createFlowProject,
  createArticleProject,
} from '../lib/startProjects'
import { getPlugins } from '../plugins'
import { docTypeIcon } from '../lib/docIcons'

type TemplateId = 'blank' | 'kinetics' | 'sketcher' | 'moleculer' | 'canvas' | 'flow' | 'article'

interface Props {
  open: boolean
  onClose: () => void
}

export default function StartWizard({ open, onClose }: Props) {
  const t = useT()
  const [template, setTemplate] = useState<TemplateId>('kinetics')

  // Per-type glyphs reused from the shared doc-type icon map so the wizard
  // cards match the MenuBar / Welcome quick-create bar / Project Explorer.
  const SketcherIcon = docTypeIcon('sketch')
  const MoleculerIcon = docTypeIcon('molecule')
  const CanvasIcon = docTypeIcon('canvas')
  const FlowIcon = docTypeIcon('flowviewer')
  const ArticleIcon = docTypeIcon('article')

  if (!open) return null

  /**
   * Plugin-gated templates: the Flow and Article cards only appear while
   * their plugin is enabled (Preferences ▸ Plugins). Read live, so closing
   * the wizard after flipping a plugin re-renders with the new card set.
   */
  const enabledPlugins = new Set(getPlugins().filter((p) => p.enabled).map((p) => p.id))
  const flowEnabled = enabledPlugins.has('flowviewer')
  const articleEnabled = enabledPlugins.has('articler')

  const handleCreate = () => {
    if (template === 'blank') createBlankProject()
    else if (template === 'sketcher') createSketcherProject()
    else if (template === 'moleculer') createMoleculerProject()
    else if (template === 'canvas') createCanvasProject()
    else if (template === 'flow') createFlowProject()
    else if (template === 'article') createArticleProject()
    else createTemplateProject()
    onClose()
  }

  const templates: { id: TemplateId; icon: React.ReactNode; title: string; desc: string }[] = [
    {
      id: 'blank',
      icon: <FilePlus size={20} />,
      title: t('start.wizard.blank'),
      desc: t('start.wizard.blankDesc'),
    },
    {
      id: 'kinetics',
      icon: <Rocket size={20} />,
      title: t('start.wizard.kinetics'),
      desc: t('start.wizard.kineticsDesc'),
    },
    {
      id: 'sketcher',
      icon: <SketcherIcon size={20} />,
      title: t('start.wizard.sketcher'),
      desc: t('start.wizard.sketcherDesc'),
    },
    {
      id: 'moleculer',
      icon: <MoleculerIcon size={20} />,
      title: t('start.wizard.moleculer'),
      desc: t('start.wizard.moleculerDesc'),
    },
    {
      id: 'canvas',
      icon: <CanvasIcon size={20} />,
      title: t('start.wizard.canvas'),
      desc: t('start.wizard.canvasDesc'),
    },
    ...(flowEnabled
      ? [
          {
            id: 'flow' as TemplateId,
            icon: <FlowIcon size={20} />,
            title: t('start.wizard.flow'),
            desc: t('start.wizard.flowDesc'),
          },
        ]
      : []),
    ...(articleEnabled
      ? [
          {
            id: 'article' as TemplateId,
            icon: <ArticleIcon size={20} />,
            title: t('start.wizard.article'),
            desc: t('start.wizard.articleDesc'),
          },
        ]
      : []),
  ]

  return (
    <div className="wizard-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="wizard-panel">
        <div className="wizard-head">
          <span className="wizard-title">{t('start.wizard.title')}</span>
          <button className="pref-close" onClick={onClose} title={t('start.wizard.cancel')} aria-label={t('start.wizard.cancel')}>
            <X size={16} />
          </button>
        </div>

        <div className="wizard-field">
          <span className="wizard-label">{t('start.wizard.template')}</span>
          <div className="wizard-templates">
            {templates.map((tp) => (
              <button
                key={tp.id}
                className={`wizard-card ${template === tp.id ? 'active' : ''}`}
                onClick={() => setTemplate(tp.id)}
                type="button"
              >
                <span className="wizard-card-icon">{tp.icon}</span>
                <span className="wizard-card-text">
                  <span className="wizard-card-title">{tp.title}</span>
                  <span className="wizard-card-desc">{tp.desc}</span>
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="wizard-actions">
          <button className="btn-ghost" onClick={onClose} type="button">
            {t('start.wizard.cancel')}
          </button>
          <button className="btn-primary" onClick={handleCreate} type="button">
            {t('start.wizard.create')}
          </button>
        </div>
      </div>
    </div>
  )
}
