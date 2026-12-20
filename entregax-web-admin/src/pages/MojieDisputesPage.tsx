// ============================================================================
// DISPUTAS DE PESO CON MOJIE — Centro de Soporte (tarea 1259)
// ============================================================================
// Control de las guías cuyo peso cobrable NO coincide con el de Mojie (China).
// El equipo de Soporte las levanta desde el ticket; aquí se les da seguimiento
// para reclamarle al proveedor. No mueve dinero del cliente.
// ============================================================================
import { useEffect, useState, useCallback, useMemo } from 'react';
import {
  Box, Typography, Paper, TextField, Button, Alert, CircularProgress,
  Table, TableHead, TableBody, TableRow, TableCell, Chip, MenuItem,
  Dialog, DialogTitle, DialogContent, DialogActions, Tabs, Tab,
} from '@mui/material';
import { Refresh as RefreshIcon, Scale as ScaleIcon, Add as AddIcon } from '@mui/icons-material';
import axios from 'axios';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';
const token = () => localStorage.getItem('token') || '';
const auth = () => ({ headers: { Authorization: `Bearer ${token()}` } });

interface Disputa {
  id: number; ticket_id: number | null; ticket_folio: string | null;
  guia: string; cliente: string | null; client_id: number | null; ctns: number | null;
  peso_sistema: number | null; peso_mojie: number | null; diferencia_kg: number | null;
  monto_estimado_mxn: number | null; moneda: string; estado: string;
  nota: string | null; resolucion: string | null;
  created_by_nombre: string | null; resuelto_nombre: string | null;
  creada: string; resuelta: string | null;
}
interface Resumen { estado: string; n: number; kg: number; monto: number; }

const ESTADO_LABEL: Record<string, string> = {
  abierta: 'Abierta',
  en_revision: 'En revisión',
  reclamada_proveedor: 'Reclamada a Mojie',
  resuelta: 'Resuelta',
  rechazada: 'Rechazada',
};
const ESTADO_COLOR: Record<string, any> = {
  abierta: 'warning', en_revision: 'info', reclamada_proveedor: 'primary',
  resuelta: 'success', rechazada: 'default',
};
const ESTADOS = ['abierta', 'en_revision', 'reclamada_proveedor', 'resuelta', 'rechazada'];
const fmt = (n: number | null | undefined, suf = '') =>
  n == null ? '—' : `${(Number(n)).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${suf}`;

export default function MojieDisputesPage() {
  const [loading, setLoading] = useState(true);
  const [disputas, setDisputas] = useState<Disputa[]>([]);
  const [resumen, setResumen] = useState<Resumen[]>([]);
  const [filtro, setFiltro] = useState<string>('todas');
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);

  // Alta manual
  const [nuevaOpen, setNuevaOpen] = useState(false);
  const [form, setForm] = useState<any>({ guia: '', cliente: '', ctns: '', peso_sistema: '', peso_mojie: '', monto_estimado_mxn: '', ticket_folio: '', nota: '' });
  // Edición / avance de estado
  const [editDisp, setEditDisp] = useState<Disputa | null>(null);
  const [editEstado, setEditEstado] = useState('');
  const [editResolucion, setEditResolucion] = useState('');

  const cargar = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const q = filtro !== 'todas' ? `?estado=${filtro}` : '';
      const r = await axios.get(`${API_URL}/api/support/mojie-disputes${q}`, auth());
      setDisputas(r.data?.disputas || []);
      setResumen(r.data?.resumen || []);
    } catch (e: any) {
      setError(e?.response?.data?.error || 'No pude cargar las disputas.');
    } finally { setLoading(false); }
  }, [filtro]);

  useEffect(() => { cargar(); }, [cargar]);

  const totalAbiertas = useMemo(() =>
    resumen.filter(r => !['resuelta', 'rechazada'].includes(r.estado)).reduce((s, r) => s + Number(r.n), 0), [resumen]);
  const kgEnDisputa = useMemo(() =>
    resumen.filter(r => !['resuelta', 'rechazada'].includes(r.estado)).reduce((s, r) => s + Number(r.kg || 0), 0), [resumen]);
  const montoEnDisputa = useMemo(() =>
    resumen.filter(r => !['resuelta', 'rechazada'].includes(r.estado)).reduce((s, r) => s + Number(r.monto || 0), 0), [resumen]);

  const crear = async () => {
    if (!form.guia.trim()) { setError('Escribe la guía.'); return; }
    setBusy(true); setError(''); setOk('');
    try {
      await axios.post(`${API_URL}/api/support/mojie-disputes`, {
        guia: form.guia.trim(), cliente: form.cliente.trim() || undefined,
        ctns: form.ctns || undefined, peso_sistema: form.peso_sistema || undefined,
        peso_mojie: form.peso_mojie || undefined, monto_estimado_mxn: form.monto_estimado_mxn || undefined,
        ticket_folio: form.ticket_folio.trim() || undefined, nota: form.nota.trim() || undefined,
      }, auth());
      setOk('Disputa registrada.'); setNuevaOpen(false);
      setForm({ guia: '', cliente: '', ctns: '', peso_sistema: '', peso_mojie: '', monto_estimado_mxn: '', ticket_folio: '', nota: '' });
      await cargar();
    } catch (e: any) { setError(e?.response?.data?.error || 'No pude registrar la disputa.'); }
    finally { setBusy(false); }
  };

  const abrirEdit = (d: Disputa) => { setEditDisp(d); setEditEstado(d.estado); setEditResolucion(d.resolucion || ''); };
  const guardarEdit = async () => {
    if (!editDisp) return;
    setBusy(true); setError(''); setOk('');
    try {
      await axios.patch(`${API_URL}/api/support/mojie-disputes/${editDisp.id}`, {
        estado: editEstado, resolucion: editResolucion.trim() || undefined,
      }, auth());
      setOk('Disputa actualizada.'); setEditDisp(null);
      await cargar();
    } catch (e: any) { setError(e?.response?.data?.error || 'No pude actualizar.'); }
    finally { setBusy(false); }
  };

  if (loading) return <Box sx={{ display: 'flex', justifyContent: 'center', p: 6 }}><CircularProgress /></Box>;

  return (
    <Box>
      <Paper sx={{ p: 2.5, mb: 2, borderLeft: '4px solid #6A1B9A' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
          <ScaleIcon sx={{ color: '#6A1B9A' }} />
          <Box sx={{ flex: 1, minWidth: 240 }}>
            <Typography sx={{ fontWeight: 700, fontSize: 18 }}>Disputas de Peso (Mojie)</Typography>
            <Typography variant="body2" color="text.secondary">
              Guías cuyo peso no coincide con Mojie. Se levantan desde el ticket y aquí se les da
              seguimiento para reclamarle al proveedor.
            </Typography>
          </Box>
          <Button startIcon={<AddIcon />} variant="outlined" onClick={() => setNuevaOpen(true)} size="small">Nueva disputa</Button>
          <Button startIcon={<RefreshIcon />} onClick={cargar} size="small">Actualizar</Button>
        </Box>
      </Paper>

      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>{error}</Alert>}
      {ok && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setOk('')}>{ok}</Alert>}

      <Box sx={{ display: 'flex', gap: 2, mb: 2, flexWrap: 'wrap' }}>
        <Paper sx={{ p: 2, minWidth: 180, bgcolor: '#F3E5F5' }}>
          <Typography variant="caption" color="text.secondary">ABIERTAS (sin cerrar)</Typography>
          <Typography sx={{ fontWeight: 800, fontSize: 22, color: '#6A1B9A' }}>{totalAbiertas}</Typography>
        </Paper>
        <Paper sx={{ p: 2, minWidth: 180 }}>
          <Typography variant="caption" color="text.secondary">KG EN DISPUTA</Typography>
          <Typography sx={{ fontWeight: 800, fontSize: 22 }}>{fmt(kgEnDisputa, ' kg')}</Typography>
        </Paper>
        <Paper sx={{ p: 2, minWidth: 180 }}>
          <Typography variant="caption" color="text.secondary">MONTO ESTIMADO</Typography>
          <Typography sx={{ fontWeight: 800, fontSize: 22 }}>{fmt(montoEnDisputa, ' MXN')}</Typography>
        </Paper>
      </Box>

      <Tabs value={filtro} onChange={(_e, v) => setFiltro(v)} sx={{ mb: 1 }} variant="scrollable" scrollButtons="auto">
        <Tab value="todas" label="Todas" />
        {ESTADOS.map(e => <Tab key={e} value={e} label={ESTADO_LABEL[e]} />)}
      </Tabs>

      <Paper sx={{ p: 2 }}>
        {disputas.length === 0 ? (
          <Alert severity="info">No hay disputas en este estado.</Alert>
        ) : (
          <Box sx={{ overflowX: 'auto' }}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Guía</TableCell>
                  <TableCell>Cliente</TableCell>
                  <TableCell align="right">Cajas</TableCell>
                  <TableCell align="right">Peso sistema</TableCell>
                  <TableCell align="right">Peso Mojie</TableCell>
                  <TableCell align="right">Dif. (kg)</TableCell>
                  <TableCell align="right">Monto est.</TableCell>
                  <TableCell>Estado</TableCell>
                  <TableCell>Ticket</TableCell>
                  <TableCell>Registró</TableCell>
                  <TableCell>Creada</TableCell>
                  <TableCell align="center">Acción</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {disputas.map(d => (
                  <TableRow key={d.id} hover>
                    <TableCell sx={{ fontWeight: 600 }}>{d.guia}</TableCell>
                    <TableCell>{d.cliente || '—'}</TableCell>
                    <TableCell align="right">{d.ctns ?? '—'}</TableCell>
                    <TableCell align="right">{fmt(d.peso_sistema, ' kg')}</TableCell>
                    <TableCell align="right">{fmt(d.peso_mojie, ' kg')}</TableCell>
                    <TableCell align="right" sx={{ fontWeight: 700, color: Number(d.diferencia_kg) > 0 ? '#C0392B' : 'inherit' }}>{fmt(d.diferencia_kg)}</TableCell>
                    <TableCell align="right">{d.monto_estimado_mxn != null ? fmt(d.monto_estimado_mxn, ` ${d.moneda}`) : '—'}</TableCell>
                    <TableCell><Chip size="small" color={ESTADO_COLOR[d.estado] || 'default'} label={ESTADO_LABEL[d.estado] || d.estado} /></TableCell>
                    <TableCell>{d.ticket_folio || '—'}</TableCell>
                    <TableCell>{d.created_by_nombre || '—'}</TableCell>
                    <TableCell>{d.creada}</TableCell>
                    <TableCell align="center"><Button size="small" onClick={() => abrirEdit(d)}>Gestionar</Button></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Box>
        )}
      </Paper>

      {/* Alta manual */}
      <Dialog open={nuevaOpen} onClose={() => !busy && setNuevaOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Nueva disputa de peso</DialogTitle>
        <DialogContent>
          <TextField label="Guía (AIR…)" value={form.guia} onChange={e => setForm({ ...form, guia: e.target.value })} fullWidth size="small" sx={{ mt: 1, mb: 2 }} autoFocus />
          <Box sx={{ display: 'flex', gap: 2, mb: 2, flexWrap: 'wrap' }}>
            <TextField label="Cliente" value={form.cliente} onChange={e => setForm({ ...form, cliente: e.target.value })} size="small" sx={{ flex: 1, minWidth: 160 }} />
            <TextField label="Cajas" value={form.ctns} onChange={e => setForm({ ...form, ctns: e.target.value.replace(/[^0-9]/g, '') })} size="small" sx={{ width: 100 }} />
          </Box>
          <Box sx={{ display: 'flex', gap: 2, mb: 2, flexWrap: 'wrap' }}>
            <TextField label="Peso sistema (kg)" value={form.peso_sistema} onChange={e => setForm({ ...form, peso_sistema: e.target.value.replace(/[^0-9.]/g, '') })} size="small" sx={{ flex: 1, minWidth: 140 }} />
            <TextField label="Peso Mojie (kg)" value={form.peso_mojie} onChange={e => setForm({ ...form, peso_mojie: e.target.value.replace(/[^0-9.]/g, '') })} size="small" sx={{ flex: 1, minWidth: 140 }} />
          </Box>
          <Box sx={{ display: 'flex', gap: 2, mb: 2, flexWrap: 'wrap' }}>
            <TextField label="Monto estimado (MXN)" value={form.monto_estimado_mxn} onChange={e => setForm({ ...form, monto_estimado_mxn: e.target.value.replace(/[^0-9.]/g, '') })} size="small" sx={{ flex: 1, minWidth: 160 }} />
            <TextField label="Folio ticket" value={form.ticket_folio} onChange={e => setForm({ ...form, ticket_folio: e.target.value })} size="small" sx={{ flex: 1, minWidth: 160 }} />
          </Box>
          <TextField label="Nota" value={form.nota} onChange={e => setForm({ ...form, nota: e.target.value })} fullWidth size="small" multiline minRows={2} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setNuevaOpen(false)} disabled={busy}>Cancelar</Button>
          <Button variant="contained" onClick={crear} disabled={busy || !form.guia.trim()}>{busy ? 'Guardando…' : 'Registrar'}</Button>
        </DialogActions>
      </Dialog>

      {/* Gestionar / avanzar estado */}
      <Dialog open={!!editDisp} onClose={() => !busy && setEditDisp(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Gestionar disputa · {editDisp?.guia}</DialogTitle>
        <DialogContent>
          {editDisp && (
            <>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                Dif. {fmt(editDisp.diferencia_kg)} kg · {editDisp.cliente || 'sin cliente'}
                {editDisp.ticket_folio ? ` · ${editDisp.ticket_folio}` : ''}
                {editDisp.nota ? ` · ${editDisp.nota}` : ''}
              </Typography>
              <TextField select label="Estado" value={editEstado} onChange={e => setEditEstado(e.target.value)} fullWidth size="small" sx={{ mb: 2 }}>
                {ESTADOS.map(e => <MenuItem key={e} value={e}>{ESTADO_LABEL[e]}</MenuItem>)}
              </TextField>
              <TextField label="Resolución / nota de seguimiento" value={editResolucion} onChange={e => setEditResolucion(e.target.value)} fullWidth size="small" multiline minRows={2} />
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditDisp(null)} disabled={busy}>Cancelar</Button>
          <Button variant="contained" onClick={guardarEdit} disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
