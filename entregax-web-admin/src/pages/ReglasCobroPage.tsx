// Reglas de Cobro (tarea 1247). Un solo lugar donde queda escrito, por servicio,
// cómo se compone cada total, mínimos, criterios por caja/master y las
// excepciones legítimas en $0. Consultable por el personal; editable por admin,
// con vigencia e historial (no se borra la regla anterior).
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Box, Paper, Typography, Stack, Chip, Button, CircularProgress, Divider,
  Dialog, DialogTitle, DialogContent, DialogActions, TextField, IconButton,
  Table, TableBody, TableCell, TableRow, Snackbar, Alert, Tooltip,
} from '@mui/material';
import HistoryIcon from '@mui/icons-material/History';
import EditIcon from '@mui/icons-material/Edit';
import AddIcon from '@mui/icons-material/Add';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import RefreshIcon from '@mui/icons-material/Refresh';
import api from '../services/api';

interface Tarifa { concepto: string; valor: string }
interface Contenido {
  resumen?: string;
  componentes?: string[];
  unidad_cobro?: string;
  minimos?: string;
  excepciones_cero?: string[];
  tarifas?: Tarifa[];
  notas?: string;
}
interface Regla {
  id: number;
  servicio_key: string;
  servicio_nombre: string;
  version: number;
  vigencia_desde: string;
  contenido: Contenido;
  creado_por_nombre?: string | null;
  nota_cambio?: string | null;
  created_at: string;
  activo?: boolean;
}

const fecha = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

function ReglaCard({ r, canEdit, onHistorial, onEditar }: {
  r: Regla; canEdit: boolean; onHistorial: (r: Regla) => void; onEditar: (r: Regla) => void;
}) {
  const c = r.contenido || {};
  return (
    <Paper variant="outlined" sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Stack direction="row" alignItems="center" spacing={1} flexWrap="wrap">
        <Typography variant="h6" fontWeight={700}>{r.servicio_nombre}</Typography>
        <Chip size="small" label={`v${r.version}`} />
        <Chip size="small" variant="outlined" label={`Vigente desde ${fecha(r.vigencia_desde)}`} />
        <Box sx={{ flex: 1 }} />
        <Tooltip title="Historial de cambios">
          <IconButton size="small" onClick={() => onHistorial(r)}><HistoryIcon fontSize="small" /></IconButton>
        </Tooltip>
        {canEdit && (
          <Tooltip title="Editar (crea una nueva versión)">
            <IconButton size="small" color="primary" onClick={() => onEditar(r)}><EditIcon fontSize="small" /></IconButton>
          </Tooltip>
        )}
      </Stack>

      {c.resumen && <Typography variant="body2">{c.resumen}</Typography>}

      {Array.isArray(c.componentes) && c.componentes.length > 0 && (
        <Box>
          <Typography variant="overline" color="text.secondary">Cómo se compone</Typography>
          <ul style={{ margin: '2px 0', paddingLeft: 18 }}>
            {c.componentes.map((x, i) => <li key={i}><Typography variant="body2">{x}</Typography></li>)}
          </ul>
        </Box>
      )}

      {c.unidad_cobro && (
        <Typography variant="body2"><strong>Unidad de cobro:</strong> {c.unidad_cobro}</Typography>
      )}
      {c.minimos && (
        <Typography variant="body2"><strong>Mínimos:</strong> {c.minimos}</Typography>
      )}

      {Array.isArray(c.excepciones_cero) && c.excepciones_cero.length > 0 && (
        <Box sx={{ bgcolor: 'warning.50', border: '1px solid', borderColor: 'warning.light', borderRadius: 1, p: 1 }}>
          <Typography variant="overline" color="warning.main">Excepciones legítimas en $0</Typography>
          <ul style={{ margin: '2px 0', paddingLeft: 18 }}>
            {c.excepciones_cero.map((x, i) => <li key={i}><Typography variant="body2">{x}</Typography></li>)}
          </ul>
        </Box>
      )}

      {Array.isArray(c.tarifas) && c.tarifas.length > 0 && (
        <Box>
          <Typography variant="overline" color="text.secondary">Tarifas vigentes</Typography>
          <Table size="small">
            <TableBody>
              {c.tarifas.map((t, i) => (
                <TableRow key={i}>
                  <TableCell sx={{ border: 0, py: 0.3 }}>{t.concepto}</TableCell>
                  <TableCell sx={{ border: 0, py: 0.3, fontWeight: 700 }} align="right">{t.valor}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}

      {c.notas && <Typography variant="caption" color="text.secondary">Nota: {c.notas}</Typography>}
    </Paper>
  );
}

export default function ReglasCobroPage() {
  const [reglas, setReglas] = useState<Regla[]>([]);
  const [loading, setLoading] = useState(false);
  const [snack, setSnack] = useState<{ msg: string; sev: 'success' | 'error' } | null>(null);
  const [historial, setHistorial] = useState<{ nombre: string; rows: Regla[] } | null>(null);
  const [editar, setEditar] = useState<Regla | null>(null);

  const role = useMemo(() => {
    try { return JSON.parse(localStorage.getItem('user') || '{}').role || ''; } catch { return ''; }
  }, []);
  const canEdit = ['super_admin', 'admin'].includes(role);

  const cargar = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/reglas-cobro');
      setReglas(res.data?.reglas || []);
    } catch (e: any) {
      setSnack({ msg: e?.response?.data?.error || 'Error al cargar las reglas', sev: 'error' });
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { cargar(); }, [cargar]);

  const verHistorial = async (r: Regla) => {
    try {
      const res = await api.get(`/reglas-cobro/${encodeURIComponent(r.servicio_key)}/historial`);
      setHistorial({ nombre: r.servicio_nombre, rows: res.data?.historial || [] });
    } catch (e: any) {
      setSnack({ msg: e?.response?.data?.error || 'No se pudo cargar el historial', sev: 'error' });
    }
  };

  return (
    <Box sx={{ p: { xs: 1.5, md: 2 } }}>
      <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1 }}>
        <Typography variant="h5" fontWeight={700}>Reglas de cobro</Typography>
        <Box sx={{ flex: 1 }} />
        <Button size="small" startIcon={<RefreshIcon />} onClick={cargar}>Actualizar</Button>
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Cómo se compone cada total por servicio, mínimos, criterios por caja o master y las excepciones
        legítimas en $0. Es la referencia única: el personal la consulta y Cajito la cita. Editar crea una
        nueva versión sin borrar la anterior (queda el historial para auditar órdenes viejas).
      </Typography>

      {loading ? (
        <Box sx={{ textAlign: 'center', py: 5 }}><CircularProgress /></Box>
      ) : (
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 2 }}>
          {reglas.map((r) => (
            <ReglaCard key={r.id} r={r} canEdit={canEdit} onHistorial={verHistorial} onEditar={setEditar} />
          ))}
        </Box>
      )}

      {/* Historial */}
      <Dialog open={!!historial} onClose={() => setHistorial(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Historial — {historial?.nombre}</DialogTitle>
        <DialogContent dividers>
          {(historial?.rows || []).map((h) => (
            <Box key={h.id} sx={{ mb: 1.5 }}>
              <Stack direction="row" spacing={1} alignItems="center">
                <Chip size="small" label={`v${h.version}`} color={h.activo ? 'success' : 'default'} />
                <Typography variant="body2" fontWeight={700}>Vigente desde {fecha(h.vigencia_desde)}</Typography>
              </Stack>
              <Typography variant="caption" color="text.secondary" display="block">
                {h.creado_por_nombre || '—'} · {fecha(h.created_at)}{h.nota_cambio ? ` · ${h.nota_cambio}` : ''}
              </Typography>
              <Divider sx={{ mt: 1 }} />
            </Box>
          ))}
          {(historial?.rows || []).length === 0 && <Typography color="text.secondary">Sin historial.</Typography>}
        </DialogContent>
        <DialogActions><Button onClick={() => setHistorial(null)}>Cerrar</Button></DialogActions>
      </Dialog>

      {editar && (
        <EditarReglaDialog
          regla={editar}
          onClose={() => setEditar(null)}
          onSaved={() => { setEditar(null); setSnack({ msg: 'Regla actualizada (nueva versión)', sev: 'success' }); cargar(); }}
          onError={(m) => setSnack({ msg: m, sev: 'error' })}
        />
      )}

      <Snackbar open={!!snack} autoHideDuration={3500} onClose={() => setSnack(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        {snack ? <Alert severity={snack.sev} onClose={() => setSnack(null)}>{snack.msg}</Alert> : undefined}
      </Snackbar>
    </Box>
  );
}

function EditarReglaDialog({ regla, onClose, onSaved, onError }: {
  regla: Regla; onClose: () => void; onSaved: () => void; onError: (m: string) => void;
}) {
  const c = regla.contenido || {};
  const [resumen, setResumen] = useState(c.resumen || '');
  const [unidad, setUnidad] = useState(c.unidad_cobro || '');
  const [minimos, setMinimos] = useState(c.minimos || '');
  const [notas, setNotas] = useState(c.notas || '');
  const [excepciones, setExcepciones] = useState((c.excepciones_cero || []).join('\n'));
  const [componentes, setComponentes] = useState((c.componentes || []).join('\n'));
  const [tarifas, setTarifas] = useState<Tarifa[]>(c.tarifas ? [...c.tarifas] : []);
  const [vigencia, setVigencia] = useState('');
  const [nota, setNota] = useState('');
  const [guardando, setGuardando] = useState(false);

  const guardar = async () => {
    setGuardando(true);
    try {
      const contenido: Contenido = {
        resumen: resumen.trim() || undefined,
        componentes: componentes.split('\n').map((s) => s.trim()).filter(Boolean),
        unidad_cobro: unidad.trim() || undefined,
        minimos: minimos.trim() || undefined,
        excepciones_cero: excepciones.split('\n').map((s) => s.trim()).filter(Boolean),
        tarifas: tarifas.filter((t) => t.concepto.trim() || t.valor.trim()),
        notas: notas.trim() || undefined,
      };
      await api.put(`/reglas-cobro/${encodeURIComponent(regla.servicio_key)}`, {
        contenido,
        vigencia_desde: vigencia || undefined,
        nota_cambio: nota.trim() || undefined,
        servicio_nombre: regla.servicio_nombre,
      });
      onSaved();
    } catch (e: any) {
      onError(e?.response?.data?.error || 'No se pudo guardar');
    } finally { setGuardando(false); }
  };

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Editar regla — {regla.servicio_nombre}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2} sx={{ mt: 0.5 }}>
          <TextField label="Resumen" value={resumen} onChange={(e) => setResumen(e.target.value)} multiline minRows={2} fullWidth />
          <TextField label="Componentes (uno por línea)" value={componentes} onChange={(e) => setComponentes(e.target.value)} multiline minRows={2} fullWidth />
          <TextField label="Unidad de cobro" value={unidad} onChange={(e) => setUnidad(e.target.value)} multiline minRows={2} fullWidth />
          <TextField label="Mínimos" value={minimos} onChange={(e) => setMinimos(e.target.value)} fullWidth />
          <TextField label="Excepciones en $0 (una por línea)" value={excepciones} onChange={(e) => setExcepciones(e.target.value)} multiline minRows={2} fullWidth />
          <Box>
            <Stack direction="row" alignItems="center" spacing={1}>
              <Typography variant="subtitle2">Tarifas</Typography>
              <IconButton size="small" onClick={() => setTarifas([...tarifas, { concepto: '', valor: '' }])}><AddIcon fontSize="small" /></IconButton>
            </Stack>
            {tarifas.map((t, i) => (
              <Stack direction="row" spacing={1} key={i} sx={{ mt: 0.5 }}>
                <TextField size="small" label="Concepto" value={t.concepto}
                  onChange={(e) => setTarifas(tarifas.map((x, j) => j === i ? { ...x, concepto: e.target.value } : x))} fullWidth />
                <TextField size="small" label="Valor" value={t.valor}
                  onChange={(e) => setTarifas(tarifas.map((x, j) => j === i ? { ...x, valor: e.target.value } : x))} sx={{ width: 160 }} />
                <IconButton size="small" onClick={() => setTarifas(tarifas.filter((_, j) => j !== i))}><DeleteOutlineIcon fontSize="small" /></IconButton>
              </Stack>
            ))}
          </Box>
          <TextField label="Notas" value={notas} onChange={(e) => setNotas(e.target.value)} multiline minRows={2} fullWidth />
          <Divider />
          <TextField label="Vigente desde (opcional, hoy si se deja vacío)" type="date" value={vigencia}
            onChange={(e) => setVigencia(e.target.value)} InputLabelProps={{ shrink: true }} fullWidth />
          <TextField label="Nota del cambio (qué cambió y por qué)" value={nota} onChange={(e) => setNota(e.target.value)} fullWidth />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancelar</Button>
        <Button variant="contained" onClick={guardar} disabled={guardando}>
          {guardando ? 'Guardando…' : 'Guardar nueva versión'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
