from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from django.db.models import Count, DecimalField, OuterRef, Q, Subquery, Sum, Value
from django.db.models.functions import Coalesce

from apps.kardex.models import Movimiento
from apps.empresas.models import Periodo
from apps.inventario.models import Producto
from apps.reportes.saldos_corte import q8

DECIMAL_ZERO = Decimal('0.00000000')


def _como_fecha(valor):
    if not valor:
        return None
    if isinstance(valor, date):
        return valor
    return date.fromisoformat(str(valor))


def _saldo_previo(empresa_id, producto_id, almacen_id, inicio):
    """
    CON-014: saldo de arranque del filtro = estado contable tras el último movimiento
    del producto anterior a `inicio` (orden oficial). Sin `inicio` el arranque es 0.
    Empresa: valores reales de su valorización. Almacén: stock del almacén × CPP global.
    """
    cero = {'cantidad': DECIMAL_ZERO, 'cpp': None, 'valor': DECIMAL_ZERO}
    if inicio is None:
        return cero
    previos = Movimiento.objects.filter(empresa_id=empresa_id, producto_id=producto_id, fecha_movimiento__lt=inicio)
    ultimo = previos.select_related('valorizacion').order_by(
        '-fecha_movimiento', '-prioridad_dia', '-secuencia', '-id',
    ).first()
    if ultimo is None:
        return cero
    val = getattr(ultimo, 'valorizacion', None)
    cpp_previo = val.cpp_empresa if val is not None else None
    if almacen_id:
        en_almacen = previos.filter(almacen_id=almacen_id)
        entradas = en_almacen.filter(naturaleza='ENTRADA').aggregate(t=Sum('cantidad_base'))['t'] or DECIMAL_ZERO
        salidas = en_almacen.filter(naturaleza='SALIDA').aggregate(t=Sum('cantidad_base'))['t'] or DECIMAL_ZERO
        cantidad = q8(entradas - salidas)
        return {'cantidad': cantidad, 'cpp': cpp_previo, 'valor': q8(cantidad * (cpp_previo or DECIMAL_ZERO))}
    if val is None:
        return cero
    return {'cantidad': val.saldo_cantidad_empresa, 'cpp': cpp_previo, 'valor': val.saldo_valor_empresa}


def obtener_documento_referencia(movimiento):
    """
    Retorna la serie-número o código representativo del documento origen del movimiento.
    BE-005: un extorno referencia el documento del movimiento que revierte.
    """
    if movimiento.movimiento_extornado_id and movimiento.movimiento_extornado:
        return f"EXTORNO {obtener_documento_referencia(movimiento.movimiento_extornado)}"
    if movimiento.documento_detalle_id and movimiento.documento_detalle:
        doc = getattr(movimiento.documento_detalle, 'documento', None)
        if doc:
            tc = getattr(doc, 'tipo_comprobante', None)
            tc_cod = getattr(tc, 'codigo_sunat', None) or (str(doc.tipo_comprobante_id) if doc.tipo_comprobante_id else '')
            serie = doc.serie_normalizada or doc.serie or ''
            num = doc.numero_normalizado or doc.numero or ''
            ref = f"{serie}-{num}".strip('-')
            if tc_cod and ref:
                return f"{tc_cod} {ref}"
            return ref or f"DOC-{doc.id}"

    if movimiento.nota_interna_detalle_id and movimiento.nota_interna_detalle:
        ni = getattr(movimiento.nota_interna_detalle, 'nota_interna', None)
        if ni:
            return f"NI-{ni.id:06d}"

    if movimiento.transferencia_detalle_id and movimiento.transferencia_detalle:
        tr = getattr(movimiento.transferencia_detalle, 'transferencia', None)
        if tr:
            return f"TR-{tr.id:06d}"

    if movimiento.transferencia_id:
        return f"TR-{movimiento.transferencia_id:06d}"

    if movimiento.saldo_inicial_id:
        return f"SI-{movimiento.saldo_inicial_id:06d}"

    return f"MOV-{movimiento.id}"


def _signo(naturaleza, cantidad, valor):
    if naturaleza == 'ENTRADA':
        return cantidad, valor
    if naturaleza == 'SALIDA':
        return -cantidad, -valor
    return DECIMAL_ZERO, valor


def _par_se_compensa(nat_extorno, cant_extorno, valor_extorno, nat_original, cant_original, valor_original):
    """True si el extorno anula exactamente al original: la suma de sus efectos es 0 en cantidad y valor."""
    if valor_extorno is None or valor_original is None:
        return False
    c1, v1 = _signo(nat_extorno, cant_extorno, valor_extorno)
    c2, v2 = _signo(nat_original, cant_original, valor_original)
    return c1 + c2 == DECIMAL_ZERO and v1 + v2 == DECIMAL_ZERO


def _efecto_movimiento(mov, val):
    """(cantidad, valor) con signo que un movimiento suma al saldo."""
    valor = val.valor_movimiento_pen if (val and val.valor_movimiento_pen is not None) else DECIMAL_ZERO
    return _signo(mov.naturaleza, mov.cantidad_base, valor)


def _saldo_mostrado(estado, pendiente, *, por_almacen):
    """
    Saldo de la fila: el del motor menos lo que suman los revertidos ocultos aún sin su par. El CPP
    de un saldo ajustado es solo un dato de la vista (valor ÷ cantidad); el costo unitario de cada
    movimiento sigue siendo el registrado por el motor.
    """
    cpp_actual = estado['cpp'] if estado['cpp'] is not None else DECIMAL_ZERO
    if not pendiente or (pendiente[0] == DECIMAL_ZERO and pendiente[1] == DECIMAL_ZERO):
        return {'saldo_cantidad': estado['cantidad'], 'cpp': cpp_actual, 'saldo_valor': estado['valor']}
    cantidad = q8(estado['cantidad'] - pendiente[0])
    if por_almacen:
        return {'saldo_cantidad': cantidad, 'cpp': cpp_actual, 'saldo_valor': q8(cantidad * cpp_actual)}
    valor = q8(estado['valor'] - pendiente[1])
    cpp_fila = (valor / cantidad).quantize(Decimal('0.000001'), rounding=ROUND_HALF_UP) if cantidad else DECIMAL_ZERO
    return {'saldo_cantidad': cantidad, 'cpp': cpp_fila, 'saldo_valor': valor}


def _fila_kardex(mov, val, saldo):
    """Fila del reporte para un movimiento; `saldo` trae saldo_cantidad, cpp y saldo_valor."""
    val_costo = val.costo_unitario_pen if (val and val.costo_unitario_pen is not None) else None
    val_total = val.valor_movimiento_pen if (val and val.valor_movimiento_pen is not None) else None

    entrada_cant = entrada_costo = entrada_val = None
    salida_cant = salida_costo = salida_val = None
    if mov.naturaleza == 'ENTRADA':
        entrada_cant = mov.cantidad_base
        entrada_costo = val_costo if val_costo is not None else DECIMAL_ZERO
        entrada_val = val_total if val_total is not None else DECIMAL_ZERO
    elif mov.naturaleza == 'SALIDA':
        salida_cant = mov.cantidad_base
        salida_costo = val_costo if val_costo is not None else DECIMAL_ZERO
        salida_val = val_total if val_total is not None else DECIMAL_ZERO
    elif mov.naturaleza == 'AJUSTE_VALOR':
        adj = val_total if val_total is not None else (mov.valor_ajuste_pen or DECIMAL_ZERO)
        if adj >= Decimal('0'):
            entrada_cant, entrada_costo, entrada_val = DECIMAL_ZERO, DECIMAL_ZERO, abs(adj)
        else:
            salida_cant, salida_costo, salida_val = DECIMAL_ZERO, DECIMAL_ZERO, abs(adj)

    return {
        'id': mov.id,
        'fecha': mov.fecha_movimiento,
        'documento_referencia': obtener_documento_referencia(mov),
        'tipo_operacion_codigo': (
            (mov.tipo_operacion.codigo_sunat or mov.tipo_operacion.codigo_interno) if mov.tipo_operacion else ''
        ),
        'tipo_operacion_descripcion': mov.tipo_operacion.descripcion if mov.tipo_operacion else '',
        'naturaleza': mov.naturaleza,
        'almacen_codigo': mov.almacen.codigo if mov.almacen else '',
        'almacen_nombre': mov.almacen.nombre if mov.almacen else '',
        'producto_id': mov.producto_id,
        'producto_codigo': mov.producto.codigo_interno if mov.producto else '',
        'producto_descripcion': mov.producto.descripcion if mov.producto else '',
        'entrada_cantidad': entrada_cant,
        'entrada_costo_unitario': entrada_costo,
        'entrada_valor': entrada_val,
        'salida_cantidad': salida_cant,
        'salida_costo_unitario': salida_costo,
        'salida_valor': salida_val,
        **saldo,
        'prioridad_dia': mov.prioridad_dia,
        'secuencia': mov.secuencia,
        'es_extorno': mov.es_extorno,
        'movimiento_extornado_id': mov.movimiento_extornado_id,
        'operacion_extornada_codigo': (
            mov.movimiento_extornado.tipo_operacion.codigo_interno
            if mov.movimiento_extornado_id and mov.movimiento_extornado else None
        ),
        'generado_por_motor': mov.generado_por_motor,
        'creado_en': mov.creado_en,
    }


ORDEN_MOTOR = ('fecha_movimiento', 'prioridad_dia', 'secuencia', 'id')
CERO_DEC = Value(DECIMAL_ZERO, output_field=DecimalField(max_digits=20, decimal_places=8))


def _clave_orden(fecha, prioridad, secuencia, pk):
    return (fecha, prioridad, secuencia, pk)


class _FilasPorPagina:
    """
    Secuencia perezosa de filas del Kardex: el paginador pide solo el tramo de la página y
    recién ahí se consultan esos movimientos en la base de datos.
    """

    def __init__(self, consulta, construir):
        self._consulta = consulta
        self._construir = construir
        self._total = None

    def count(self):
        if self._total is None:
            self._total = self._consulta.count()
        return self._total

    def __len__(self):
        return self.count()

    def __getitem__(self, indice):
        if not isinstance(indice, slice):
            return self[indice:indice + 1][0]
        # Dos pasos: el salto (OFFSET) se hace solo sobre ids, por el índice y sin uniones; luego
        # se traen completas únicamente las filas de la página. Así la última página cuesta lo
        # mismo que la primera (antes Postgres armaba con todas sus uniones las filas saltadas).
        ids = list(self._consulta.values_list('id', flat=True)[indice])
        movimientos = self._consulta.order_by().in_bulk(ids)
        return [self._construir(movimientos[pk]) for pk in ids]

    def __iter__(self):
        for mov in self._consulta.iterator(chunk_size=2000):
            yield self._construir(mov)


def _ultimo_estado_por_producto(empresa_id, consulta, *, ultimo=True, producto_id=None):
    """
    Estado (cantidad, cpp, valor) y clave de orden del último (o primer) movimiento de cada
    producto dentro de `consulta`. Una subconsulta por producto con LIMIT 1 usa el índice
    (empresa, producto, fecha, prioridad, secuencia, id): no recorre todos los movimientos.
    """
    orden = [f'-{c}' for c in ORDEN_MOTOR] if ultimo else list(ORDEN_MOTOR)
    productos = Producto.objects.filter(empresa_id=empresa_id)
    if producto_id:
        productos = productos.filter(pk=producto_id)
    sub = consulta.filter(producto_id=OuterRef('pk')).order_by(*orden).values('id')[:1]
    ids = [i for i in productos.annotate(_mov=Subquery(sub)).values_list('_mov', flat=True) if i is not None]
    filas = Movimiento.objects.filter(pk__in=ids).values_list(
        'producto_id', 'valorizacion__id', 'valorizacion__saldo_cantidad_empresa',
        'valorizacion__cpp_empresa', 'valorizacion__saldo_valor_empresa', *ORDEN_MOTOR,
    )
    estados = {}
    for prod_id, val_id, cantidad, cpp, valor, *clave in filas:
        if val_id is None:
            estados[prod_id] = ({'cantidad': DECIMAL_ZERO, 'cpp': None, 'valor': DECIMAL_ZERO}, tuple(clave))
        else:
            estados[prod_id] = ({'cantidad': cantidad, 'cpp': cpp, 'valor': valor}, tuple(clave))
    return estados


def _consulta_por_paginas(*, empresa_id, ventana, pareja, producto_id, periodo_id, tipo_operacion_id,
                          fecha_desde, fecha_hasta, inicio, ambito_saldo):
    """Kardex sin filtro de almacén resuelto en SQL: mismo resultado que el recorrido completo."""
    cero = {'cantidad': DECIMAL_ZERO, 'cpp': None, 'valor': DECIMAL_ZERO}

    # Saldos de arranque (mismo criterio que _saldo_previo, en una sola consulta).
    previos = {}
    if inicio is not None:
        base = Movimiento.objects.filter(empresa_id=empresa_id, fecha_movimiento__lt=inicio)
        if producto_id:
            base = base.filter(producto_id=producto_id)
        previos = {
            pid: est for pid, (est, _) in _ultimo_estado_por_producto(empresa_id, base, producto_id=producto_id).items()
        }

    finales_ventana = _ultimo_estado_por_producto(empresa_id, ventana, producto_id=producto_id)
    primeros = _ultimo_estado_por_producto(empresa_id, ventana, ultimo=False, producto_id=producto_id)

    # Mismo orden de productos que el recorrido: filtro, previos por id y luego por primera aparición.
    orden_productos = []
    if producto_id:
        orden_productos.append(int(producto_id))
    elif inicio is not None:
        orden_productos.extend(sorted(previos))
    vistos = set(orden_productos)
    for pid, _ in sorted(primeros.items(), key=lambda item: item[1][1]):
        if pid not in vistos:
            orden_productos.append(pid)
            vistos.add(pid)

    iniciales = {pid: dict(previos.get(pid, cero)) for pid in orden_productos}
    finales = {pid: (finales_ventana[pid][0] if pid in finales_ventana else iniciales[pid]) for pid in orden_productos}

    # Revertidos ocultos: entre un movimiento oculto y su par, las filas visibles del mismo producto
    # descuentan el efecto del primero (igual que `pendientes` en el recorrido).
    tramos = {}
    if pareja:
        datos = {
            pk: (prod, _clave_orden(f, p, s, pk), _signo(nat, cant, valor or DECIMAL_ZERO))
            for pk, prod, f, p, s, nat, cant, valor in Movimiento.objects.filter(pk__in=list(pareja)).values_list(
                'pk', 'producto_id', *ORDEN_MOTOR[:3], 'naturaleza', 'cantidad_base',
                'valorizacion__valor_movimiento_pen',
            )
        }
        for pk, otro in pareja.items():
            if pk < otro or otro not in datos or pk not in datos:
                continue
            a, b = sorted((datos[pk], datos[otro]), key=lambda d: d[1])
            tramos.setdefault(a[0], []).append((a[1], b[1], a[2]))

    def construir(mov):
        val = mov.valorizacion
        estado = {'cantidad': val.saldo_cantidad_empresa, 'cpp': val.cpp_empresa, 'valor': val.saldo_valor_empresa}
        pendiente = None
        clave = _clave_orden(mov.fecha_movimiento, mov.prioridad_dia, mov.secuencia, mov.pk)
        for desde, hasta, efecto in tramos.get(mov.producto_id, ()):
            if desde < clave < hasta:
                pendiente = pendiente or [DECIMAL_ZERO, DECIMAL_ZERO]
                pendiente[0] += efecto[0]
                pendiente[1] += efecto[1]
        return _fila_kardex(mov, val, _saldo_mostrado(estado, pendiente, por_almacen=False))

    visibles = ventana
    if pareja:
        visibles = visibles.exclude(pk__in=list(pareja))
    if tipo_operacion_id:
        visibles = visibles.filter(tipo_operacion_id=int(tipo_operacion_id))

    ajuste = Coalesce('valorizacion__valor_movimiento_pen', 'valor_ajuste_pen', CERO_DEC)
    valor_mov = Coalesce('valorizacion__valor_movimiento_pen', CERO_DEC)
    totales = visibles.order_by().annotate(_ajuste=ajuste, _valor=valor_mov).aggregate(
        entradas_cantidad=Sum('cantidad_base', filter=Q(naturaleza='ENTRADA')),
        entradas_valor=Sum('_valor', filter=Q(naturaleza='ENTRADA')),
        salidas_cantidad=Sum('cantidad_base', filter=Q(naturaleza='SALIDA')),
        salidas_valor=Sum('_valor', filter=Q(naturaleza='SALIDA')),
        ajuste_suma=Sum('_ajuste', filter=Q(naturaleza='AJUSTE_VALOR', _ajuste__gte=0)),
        ajuste_resta=Sum('_ajuste', filter=Q(naturaleza='AJUSTE_VALOR', _ajuste__lt=0)),
        registros=Count('id'),
    )
    t = {k: (v if v is not None else DECIMAL_ZERO) for k, v in totales.items()}

    productos = Producto.objects.in_bulk(orden_productos)
    saldos_iniciales = []
    for prod_id in orden_productos:
        ini = iniciales[prod_id]
        prod = productos.get(prod_id)
        saldos_iniciales.append({
            'producto_id': prod_id,
            'producto_codigo': prod.codigo_interno if prod else '',
            'cantidad': q8(ini['cantidad']),
            'cpp': q8(ini['cpp']) if ini['cpp'] is not None else None,
            'valor': q8(ini['valor']),
        })
    cpp_final = finales[orden_productos[0]]['cpp'] if len(orden_productos) == 1 else None

    resumen = {
        'total_entradas_cantidad': q8(t['entradas_cantidad']),
        'total_entradas_valor': q8(t['entradas_valor'] + t['ajuste_suma']),
        'total_salidas_cantidad': q8(t['salidas_cantidad']),
        'total_salidas_valor': q8(t['salidas_valor'] - t['ajuste_resta']),
        'saldo_inicial_cantidad': q8(sum((e['cantidad'] for e in iniciales.values()), DECIMAL_ZERO)),
        'saldo_inicial_valor': q8(sum((e['valor'] for e in iniciales.values()), DECIMAL_ZERO)),
        'saldo_final_cantidad': q8(sum((e['cantidad'] for e in finales.values()), DECIMAL_ZERO)),
        'cpp_final': q8(cpp_final) if cpp_final is not None else None,
        'saldo_final_valor': q8(sum((e['valor'] for e in finales.values()), DECIMAL_ZERO)),
        'total_registros': int(t['registros']),
        'ambito_saldo': ambito_saldo,
    }

    return {
        'empresa_id': empresa_id,
        'filtros': {
            'producto_id': producto_id,
            'periodo_id': periodo_id,
            'almacen_id': None,
            'tipo_operacion_id': tipo_operacion_id,
            'fecha_desde': fecha_desde,
            'fecha_hasta': fecha_hasta,
        },
        'resumen': resumen,
        'saldos_iniciales': saldos_iniciales,
        'movimientos': _FilasPorPagina(visibles, construir),
    }


def consultar_kardex_valorizado(
    empresa_id: int,
    producto_id: int = None,
    periodo_id: int = None,
    almacen_id: int = None,
    tipo_operacion_id: int = None,
    fecha_desde: str = None,
    fecha_hasta: str = None,
    ocultar_revertidos: bool = False,
    paginado: bool = False,
):
    """
    Consulta oficial del Kardex Valorizado bajo el orden cronológico estricto del motor:
    (fecha_movimiento, prioridad_dia, secuencia, id).
    Aplica filtros oficiales y calcula totales de entradas, salidas y saldos.

    `paginado=True` (consulta por páginas desde la pantalla): sin filtro de almacén, las filas se
    piden a la base de datos por página y el saldo de cada una sale de la valorización guardada por
    el motor; el resumen se calcula con agregados SQL. El resultado es el mismo que el recorrido
    completo, pero ya no se procesan todos los movimientos en cada página.
    """
    # CON-014: el saldo valorizado de cada fila es el valor contable real acumulado por el
    # motor (ValorizacionMovimiento.saldo_*_empresa), no cantidad × CPP. El motor valoriza
    # por empresa + producto (CPP global); con filtro de almacén la cantidad es el stock
    # del almacén y su valor es cantidad × CPP global (no existe un valor por almacén):
    # se informa como ambito_saldo = 'ALMACEN'.
    ambito_saldo = 'ALMACEN' if almacen_id else 'EMPRESA'
    periodo = Periodo.objects.filter(pk=periodo_id, empresa_id=empresa_id).first() if periodo_id else None
    inicios = [d for d in (_como_fecha(fecha_desde), periodo.fecha_inicio if periodo else None) if d]
    inicio = max(inicios) if inicios else None

    # Ventana del reporte SIN el filtro de tipo de operación: el saldo de cada fila debe
    # incluir los movimientos ocultos por ese filtro.
    ventana = Movimiento.objects.filter(empresa_id=empresa_id).select_related(
        'valorizacion',
        'tipo_operacion',
        'almacen',
        'producto',
        'documento_detalle__documento__tipo_comprobante',
        'nota_interna_detalle__nota_interna',
        'transferencia_detalle__transferencia',
        'transferencia',
        'saldo_inicial',
        'movimiento_extornado__tipo_operacion',
        'movimiento_extornado__documento_detalle__documento__tipo_comprobante',
        'movimiento_extornado__nota_interna_detalle__nota_interna',
    )
    if periodo_id:
        ventana = ventana.filter(periodo_id=periodo_id)
    if producto_id:
        ventana = ventana.filter(producto_id=producto_id)
    if almacen_id:
        ventana = ventana.filter(almacen_id=almacen_id)
    if fecha_desde:
        ventana = ventana.filter(fecha_movimiento__gte=fecha_desde)
    if fecha_hasta:
        ventana = ventana.filter(fecha_movimiento__lte=fecha_hasta)

    # Ocultar revertidos: el movimiento original y su extorno, cuando ambos están en la ventana.
    # Solo se oculta un par que se compensa exactamente (cantidad y valor): así ocultarlo no
    # cambia ningún saldo. Un par que no se compensa queda visible.
    pareja = {}
    if ocultar_revertidos:
        pares = ventana.filter(
            es_extorno=True, movimiento_extornado_id__in=ventana.order_by().values('pk'),
        ).values_list(
            'pk', 'movimiento_extornado_id',
            'naturaleza', 'cantidad_base', 'valorizacion__valor_movimiento_pen',
            'movimiento_extornado__naturaleza', 'movimiento_extornado__cantidad_base',
            'movimiento_extornado__valorizacion__valor_movimiento_pen',
        )
        for extorno_id, original_id, *datos in pares.iterator():
            if _par_se_compensa(*datos):
                pareja[extorno_id] = original_id
                pareja[original_id] = extorno_id
    ids_revertidos = set(pareja)
    # Efecto (cantidad, valor) de los ocultos cuyo par aún no apareció en el orden del motor. El
    # mismo día la entrada va antes que la salida, así que entre un movimiento oculto y su extorno
    # puede haber filas visibles: a esas se les descuenta lo pendiente para que cada saldo cuadre
    # con la fila visible anterior. Al llegar el par el pendiente vuelve a cero.
    pendientes = {}
    efectos_ocultos = {}

    # Orden cronológico oficial del motor Kardex
    ventana = ventana.order_by('fecha_movimiento', 'prioridad_dia', 'secuencia', 'id')

    if paginado and not almacen_id and not ventana.filter(valorizacion__isnull=True).exists():
        return _consulta_por_paginas(
            empresa_id=empresa_id, ventana=ventana, pareja=pareja, producto_id=producto_id,
            periodo_id=periodo_id, tipo_operacion_id=tipo_operacion_id, fecha_desde=fecha_desde,
            fecha_hasta=fecha_hasta, inicio=inicio, ambito_saldo=ambito_saldo,
        )

    filas = []
    total_entradas_cant = DECIMAL_ZERO
    total_entradas_val = DECIMAL_ZERO
    total_salidas_cant = DECIMAL_ZERO
    total_salidas_val = DECIMAL_ZERO

    # Saldo de arranque y estado progresivo por producto (cantidad, cpp, valor).
    estados = {}
    iniciales = {}

    def estado_de(prod_id):
        if prod_id not in estados:
            iniciales[prod_id] = _saldo_previo(empresa_id, prod_id, almacen_id, inicio)
            estados[prod_id] = dict(iniciales[prod_id])
        return estados[prod_id]

    if producto_id:
        estado_de(producto_id)
    elif inicio is not None:
        # B10-07: sin filtro de producto, los productos con saldo anterior al inicio y sin
        # movimientos en la ventana también forman parte del saldo de la empresa (o almacén).
        previos = Movimiento.objects.filter(empresa_id=empresa_id, fecha_movimiento__lt=inicio)
        if almacen_id:
            previos = previos.filter(almacen_id=almacen_id)
        for prod_id in previos.order_by('producto_id').values_list('producto_id', flat=True).distinct():
            estado_de(prod_id)

    for mov in ventana:
        estado = estado_de(mov.producto_id)
        val = getattr(mov, 'valorizacion', None)
        if almacen_id:
            if mov.naturaleza == 'ENTRADA':
                estado['cantidad'] = q8(estado['cantidad'] + mov.cantidad_base)
            elif mov.naturaleza == 'SALIDA':
                estado['cantidad'] = q8(estado['cantidad'] - mov.cantidad_base)
            if val is not None and val.cpp_empresa is not None:
                estado['cpp'] = val.cpp_empresa
            estado['valor'] = q8(estado['cantidad'] * (estado['cpp'] or DECIMAL_ZERO))
        elif val is not None and val.saldo_valor_empresa is not None:
            estado['cantidad'] = val.saldo_cantidad_empresa
            estado['cpp'] = val.cpp_empresa
            estado['valor'] = val.saldo_valor_empresa
        else:
            # Sin valorización (no debería ocurrir en movimientos confirmados): se
            # arrastra el valor anterior y solo cambia la cantidad.
            if mov.naturaleza == 'ENTRADA':
                estado['cantidad'] = q8(estado['cantidad'] + mov.cantidad_base)
            elif mov.naturaleza == 'SALIDA':
                estado['cantidad'] = q8(estado['cantidad'] - mov.cantidad_base)

        # Ambos movimientos siguen contando para reconstruir saldos históricos.
        if mov.pk in ids_revertidos:
            pendiente = pendientes.setdefault(mov.producto_id, [DECIMAL_ZERO, DECIMAL_ZERO])
            otro = pareja[mov.pk]
            if otro in efectos_ocultos:
                # El par ya se validó como compensado (_par_se_compensa): su efecto anula al del primero.
                cantidad_otro, valor_otro = efectos_ocultos.pop(otro)
                pendiente[0] -= cantidad_otro
                pendiente[1] -= valor_otro
            else:
                efecto = _efecto_movimiento(mov, val)
                efectos_ocultos[mov.pk] = efecto
                pendiente[0] += efecto[0]
                pendiente[1] += efecto[1]
            continue
        if tipo_operacion_id and mov.tipo_operacion_id != int(tipo_operacion_id):
            continue

        fila = _fila_kardex(
            mov, val, _saldo_mostrado(estado, pendientes.get(mov.producto_id), por_almacen=bool(almacen_id)),
        )
        total_entradas_cant += fila['entrada_cantidad'] or DECIMAL_ZERO
        total_entradas_val += fila['entrada_valor'] or DECIMAL_ZERO
        total_salidas_cant += fila['salida_cantidad'] or DECIMAL_ZERO
        total_salidas_val += fila['salida_valor'] or DECIMAL_ZERO
        filas.append(fila)

    # Saldos de arranque y finales por producto (los finales incluyen los movimientos
    # de la ventana ocultos por el filtro de tipo de operación).
    productos = Producto.objects.in_bulk(list(estados))
    saldos_iniciales = []
    for prod_id, ini in iniciales.items():
        prod = productos.get(prod_id)
        saldos_iniciales.append({
            'producto_id': prod_id,
            'producto_codigo': prod.codigo_interno if prod else '',
            'cantidad': q8(ini['cantidad']),
            'cpp': q8(ini['cpp']) if ini['cpp'] is not None else None,
            'valor': q8(ini['valor']),
        })
    saldo_inicial_cantidad = sum((e['cantidad'] for e in iniciales.values()), DECIMAL_ZERO)
    saldo_inicial_valor = sum((e['valor'] for e in iniciales.values()), DECIMAL_ZERO)
    saldo_final_cantidad = sum((e['cantidad'] for e in estados.values()), DECIMAL_ZERO)
    saldo_final_valor = sum((e['valor'] for e in estados.values()), DECIMAL_ZERO)
    # Un CPP de cierre solo tiene sentido para un único producto.
    cpp_final = next(iter(estados.values()))['cpp'] if len(estados) == 1 else None

    resumen = {
        'total_entradas_cantidad': total_entradas_cant.quantize(Decimal('0.00000001'), rounding=ROUND_HALF_UP),
        'total_entradas_valor': total_entradas_val.quantize(Decimal('0.00000001'), rounding=ROUND_HALF_UP),
        'total_salidas_cantidad': total_salidas_cant.quantize(Decimal('0.00000001'), rounding=ROUND_HALF_UP),
        'total_salidas_valor': total_salidas_val.quantize(Decimal('0.00000001'), rounding=ROUND_HALF_UP),
        'saldo_inicial_cantidad': q8(saldo_inicial_cantidad),
        'saldo_inicial_valor': q8(saldo_inicial_valor),
        'saldo_final_cantidad': saldo_final_cantidad.quantize(Decimal('0.00000001'), rounding=ROUND_HALF_UP),
        'cpp_final': cpp_final.quantize(Decimal('0.00000001'), rounding=ROUND_HALF_UP) if cpp_final is not None else None,
        'saldo_final_valor': saldo_final_valor.quantize(Decimal('0.00000001'), rounding=ROUND_HALF_UP),
        'total_registros': len(filas),
        'ambito_saldo': ambito_saldo,
    }

    return {
        'empresa_id': empresa_id,
        'filtros': {
            'producto_id': producto_id,
            'periodo_id': periodo_id,
            'almacen_id': almacen_id,
            'tipo_operacion_id': tipo_operacion_id,
            'fecha_desde': fecha_desde,
            'fecha_hasta': fecha_hasta,
        },
        'resumen': resumen,
        'saldos_iniciales': saldos_iniciales,
        'movimientos': filas,
    }
