import { useState, useEffect } from 'react';
import { createKnowledge, getKnowledgeYaml, updateKnowledgeContent } from '../api/knowledge';
import { apiErrorMessage } from '../api/operatorSession';
import { extractTemplateParams } from '../utils/workflowTemplateParams';
import { Alert, AlertDescription } from './ui/alert';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { Field } from './ui/field';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import type { KnowledgeItem } from '../types';

interface Props {
  item: KnowledgeItem | null; // null = create mode
  onClose: () => void;
  onSaved: () => void;
}

export default function TemplateEditorModal({ item, onClose, onSaved }: Props) {
  const isEdit = !!item;
  const [name, setName] = useState(item?.name ?? '');
  const [description, setDescription] = useState(item?.description ?? '');
  const [yaml, setYaml] = useState('');
  const [loading, setLoading] = useState(!isEdit ? false : true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [attemptedSave, setAttemptedSave] = useState(false);

  useEffect(() => {
    if (item) {
      getKnowledgeYaml(item.id)
        .then((y) => setYaml(y || ''))
        .catch((err) => {
          // Never leave the editor silently empty: a failed read would look like
          // a template with no content.
          setYaml('');
          setError(apiErrorMessage(err, 'Failed to load the template YAML.'));
        })
        .finally(() => setLoading(false));
    }
  }, [item]);

  const detectedParams = extractTemplateParams(yaml);
  // The save rule is unchanged (a name and YAML are required); the failure now
  // lives on the affected field instead of a detached line.
  const nameError = attemptedSave && !name.trim() ? 'Name is required.' : undefined;
  const yamlError = attemptedSave && !yaml.trim() ? 'YAML is required.' : undefined;

  const handleSave = async () => {
    setAttemptedSave(true);
    if (!name.trim() || !yaml.trim()) { return; }
    setSaving(true);
    setError('');
    try {
      if (isEdit) {
        await updateKnowledgeContent(item!.id, { description, content: yaml, yamlContent: yaml });
      } else {
        await createKnowledge({
          name: name.trim(),
          type: 'WORKFLOW' as any,
          description,
          content: yaml,
          yamlContent: yaml,
        } as any);
      }
      onSaved();
    } catch (e: unknown) {
      setError(apiErrorMessage(e, (e as Error)?.message ?? 'Save failed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        className="z-50! gap-4 rounded-[10px]! border-border! bg-card! p-4 shadow-lg!"
        aria-modal="true"
        aria-labelledby="tpl-editor-title"
        style={{
          width: 'min(640px, 94vw)',
          height: 'auto',
          maxWidth: 'calc(100vw - 2rem)',
          maxHeight: '85vh',
          overflow: 'auto',
        }}
      >
        <DialogTitle id="tpl-editor-title" className="pr-10">
          {isEdit ? 'Edit' : 'Create'} Workflow Template
        </DialogTitle>

        {loading ? (
          <p role="status" className="text-sm leading-[22px] text-muted-foreground">
            Loading YAML...
          </p>
        ) : (
          <>
            {!isEdit && (
              <Field id="template-name" label="Name" error={nameError}>
                {(control) => (
                  <Input
                    {...control}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="my-workflow"
                  />
                )}
              </Field>
            )}
            <Field id="template-description" label="Description">
              {(control) => (
                <Input
                  {...control}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="What this workflow does"
                />
              )}
            </Field>
            <Field id="template-yaml" label="YAML template" error={yamlError}>
              {(control) => (
                <Textarea
                  {...control}
                  value={yaml}
                  onChange={(e) => setYaml(e.target.value)}
                  rows={14}
                  placeholder={'steps:\n  - kind: ba\n    agent_role: ba\n    prompt_template: "Analyze issue {issueRef}..."\n    max_iterations: 15'}
                  className="min-h-56 font-mono text-xs"
                />
              )}
            </Field>
            {detectedParams.length > 0 && (
              <p className="text-xs leading-[18px] text-muted-foreground">
                Detected parameters: <code className="font-mono text-foreground">{detectedParams.join(', ')}</code>
              </p>
            )}
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              <Button
                onClick={handleSave}
                disabled={loading}
                busy={saving}
                busyLabel="Saving..."
              >
                Save
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
