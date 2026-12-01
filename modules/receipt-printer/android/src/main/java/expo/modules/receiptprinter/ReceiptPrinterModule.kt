package expo.modules.receiptprinter

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Color
import android.graphics.Typeface
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import org.json.JSONObject
import java.util.Locale
import java.text.SimpleDateFormat
import java.util.TimeZone
import android.net.Uri
import java.io.ByteArrayOutputStream
import java.net.URL
import android.Manifest
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.InetSocketAddress
import java.net.Socket
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class ReceiptPrinterModule : Module() {
  private val io = Executors.newSingleThreadExecutor()
  private val watchdog = Executors.newSingleThreadScheduledExecutor()
  private val main = Handler(Looper.getMainLooper())
  private var tcp: Socket? = null
  private var bt: BluetoothSocket? = null
  private var target = ""
  private var receiver: BroadcastReceiver? = null
  @Volatile private var scanPromise: Promise? = null
  private var scanFinish: Runnable? = null
  private val found = linkedMapOf<String, Map<String, Any>>()
  private fun context(): Context = appContext.reactContext ?: error("Application is not ready.")
  private fun adapter(): BluetoothAdapter = (context().getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter ?: error("Bluetooth is not available on this device.")
  private fun checkPermissions() {
    val c = context()
    if (Build.VERSION.SDK_INT >= 31) {
      if (c.checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) != PackageManager.PERMISSION_GRANTED || c.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) error("Allow Nearby devices permission to use Bluetooth printing.")
    } else if (Build.VERSION.SDK_INT >= 23 && c.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) error("Allow location permission to discover Bluetooth printers.")
  }
  private fun connected() = (tcp?.isConnected == true && tcp?.isClosed == false) || bt?.isConnected == true
  private fun closeConnection() {
    try { tcp?.close() } catch (_: Exception) {}
    try { bt?.close() } catch (_: Exception) {}
    tcp = null; bt = null; target = ""
  }
  private fun cleanupScan() {
    scanFinish?.let { main.removeCallbacks(it) }; scanFinish = null
    receiver?.let { try { context().unregisterReceiver(it) } catch (_: Exception) {} }; receiver = null
    try { if (adapter().isDiscovering) adapter().cancelDiscovery() } catch (_: Exception) {}
  }
  private fun finishScan() {
    val promise = scanPromise ?: return
    scanPromise = null; cleanupScan(); promise.resolve(found.values.toList())
  }
  private fun addDevice(device: BluetoothDevice) {
    if (device.type == BluetoothDevice.DEVICE_TYPE_LE) return // BLE/GATT is not SPP.
    val id = device.address ?: return
    found[id] = mapOf("id" to id, "name" to (device.name ?: "Bluetooth device"), "paired" to (device.bondState == BluetoothDevice.BOND_BONDED))
  }
  private fun work(promise: Promise, action: () -> Any?) {
    io.execute {
      try { promise.resolve(action()) } catch (e: Exception) {
        promise.reject("ERR_PRINTER", e.message ?: "Printer operation failed.", e)
      }
    }
  }
  private fun logoBytes(uri: String, dots: Int): ByteArray {
    if (uri.isBlank()) error("Restaurant logo could not be loaded. No print job was sent.")
    val bitmap = when {
      uri.startsWith("http://") || uri.startsWith("https://") -> {
        val connection = URL(uri).openConnection().apply { connectTimeout = 8000; readTimeout = 8000 }
        connection.getInputStream().use { BitmapFactory.decodeStream(it) }
      }
      uri.startsWith("file://") -> BitmapFactory.decodeFile(Uri.parse(uri).path)
      uri.startsWith("content://") -> context().contentResolver.openInputStream(Uri.parse(uri)).use { BitmapFactory.decodeStream(it) }
      uri.startsWith("asset:/") -> context().assets.open(uri.removePrefix("asset:/")).use { BitmapFactory.decodeStream(it) }
      else -> { val id = context().resources.getIdentifier(uri, "drawable", context().packageName); if (id == 0) null else BitmapFactory.decodeResource(context().resources, id) }
    } ?: error("Restaurant logo could not be loaded. No print job was sent.")
    val w = (dots.coerceIn(192,832) / 2).coerceAtMost(320)
    val h = (bitmap.height.toDouble() * w / bitmap.width).toInt().coerceIn(1,400)
    val scaled = Bitmap.createScaledBitmap(bitmap,w,h,true)
    val rowBytes = (w + 7) / 8
    val out = ByteArrayOutputStream()
    out.write(byteArrayOf(27,64,27,97,1,29,118,48,0,(rowBytes and 255).toByte(),(rowBytes shr 8).toByte(),(h and 255).toByte(),(h shr 8).toByte()))
    for (y in 0 until h) for (bx in 0 until rowBytes) {
      var value = 0
      for (bit in 0..7) { val x=bx*8+bit; if(x<w) { val pixel=scaled.getPixel(x,y); val alpha=(pixel ushr 24) and 255; val luminance=(((pixel shr 16) and 255)*299+((pixel shr 8) and 255)*587+(pixel and 255)*114)/1000; if(alpha>100 && luminance<170)value=value or (128 shr bit) } }
      out.write(value)
    }
    out.write(byteArrayOf(10,27,97,0))
    if(scaled !== bitmap)scaled.recycle(); bitmap.recycle()
    return out.toByteArray()
  }
  private fun writePaced(output: java.io.OutputStream, bytes: ByteArray) {
    var offset=0
    while(offset<bytes.size){val count=minOf(512,bytes.size-offset);output.write(bytes,offset,count);offset+=count;if(offset<bytes.size)Thread.sleep(10)}
  }
  private fun billBytes(payload: String): ByteArray {
    val options=JSONObject(payload); val bill=options.getJSONObject("bill")
    val dots=options.getInt("dots").coerceIn(192,832)
    val factor=options.optDouble("scale",1.0).coerceIn(0.8,1.2)
    val font=options.optString("font","normal")
    val fontPixels=((if(font=="small")20 else if(font=="large")30 else 24)*factor).toFloat()
    val pad=when(options.optString("margin")){"wide"->28;"narrow"->6;else->16}
    val contentWidth=dots-pad*2
    val rows=mutableListOf<Triple<StaticLayout,Int,Int>>()
    val paint=TextPaint(Paint.ANTI_ALIAS_FLAG).apply{color=Color.BLACK;textSize=fontPixels;typeface=Typeface.DEFAULT}
    var totalHeight=12
    fun add(text:String,bold:Boolean=false,center:Boolean=false,gap:Int=6) {
      if(text.length>1000)error("A receipt line is too long.")
      val p=TextPaint(paint).apply{typeface=if(bold)Typeface.DEFAULT_BOLD else Typeface.DEFAULT}
      val layout=StaticLayout.Builder.obtain(text,0,text.length,p,contentWidth)
        .setAlignment(if(center)Layout.Alignment.ALIGN_CENTER else Layout.Alignment.ALIGN_NORMAL).setIncludePad(false).build()
      rows.add(Triple(layout,totalHeight,pad));totalHeight+=layout.height+gap
    }
    fun amount(label:String,value:Double,bold:Boolean=false) {
      if(!value.isFinite())error("Invalid bill amount.")
      // Right-aligned amount on its own row avoids truncation on narrow receipts.
      add(label,bold,gap=1)
      val formatted=String.format(Locale.US,"%,.2f",value)
      val p=TextPaint(paint).apply{typeface=if(bold)Typeface.DEFAULT_BOLD else Typeface.DEFAULT}
      val layout=StaticLayout.Builder.obtain(formatted,0,formatted.length,p,contentWidth).setAlignment(Layout.Alignment.ALIGN_OPPOSITE).setIncludePad(false).build()
      rows.add(Triple(layout,totalHeight,pad));totalHeight+=layout.height+8
    }
    add("Table - "+bill.getString("tableNo"),true,true)
    val invoice=bill.optString("invoiceNo").ifBlank{"POS bill"};add("Invoice: "+invoice,false,true)
    val stamp=bill.getString("issuedAt")
    val printedTime=try{val input=SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",Locale.US).apply{timeZone=TimeZone.getTimeZone("UTC")};val output=SimpleDateFormat("dd MMM yyyy  HH:mm",Locale.US).apply{timeZone=TimeZone.getTimeZone("Asia/Colombo")};output.format(input.parse(stamp)!!)}catch(_:Exception){stamp}
    add(printedTime,false,true);add("PROVISIONAL BILL",true,true);add("Not a payment receipt",false,true,14)
    add("--------------------------------")
    val items=bill.getJSONArray("lines")
    if(items.length()==0||items.length()>300)error("Invalid bill length.")
    for(i in 0 until items.length()) {
      val item=items.getJSONObject(i);val qty=item.getDouble("quantity");val unit=item.getDouble("unitPrice");val value=item.getDouble("amount")
      if(!qty.isFinite()||qty<=0||!unit.isFinite()||unit<0)error("Invalid bill item.")
      add(item.getString("description"),true)
      amount(String.format(Locale.US,"%s x %,.2f",java.math.BigDecimal.valueOf(qty).stripTrailingZeros().toPlainString(),unit),value)
      val note=item.optString("remark");if(note.isNotBlank())add(note)
    }
    add("--------------------------------")
    amount("Gross Total (Lkr)",bill.getDouble("grossTotal"))
    val adjustment=bill.getDouble("adjustment");if(kotlin.math.abs(adjustment)>0.005)amount("POS adjustments (net)",adjustment)
    amount("Net Total (Lkr)",bill.getDouble("netTotal"),true)
    add("Thank you for dining with us",false,true,16)
    if(totalHeight>16000)error("This receipt is too long. Please print it from the POS.")
    val bitmap=Bitmap.createBitmap(dots,totalHeight+12,Bitmap.Config.ARGB_8888)
    try {
      val canvas=Canvas(bitmap);canvas.drawColor(Color.WHITE)
      for((layout,y,x) in rows){canvas.save();canvas.translate(x.toFloat(),y.toFloat());layout.draw(canvas);canvas.restore()}
      val out=ByteArrayOutputStream()
      out.write(logoBytes(options.getString("logoUri"),dots))
      out.write(byteArrayOf(27,64,27,97,0))
      val rowBytes=(dots+7)/8
      var start=0
      while(start<bitmap.height) {
        val h=minOf(256,bitmap.height-start)
        out.write(byteArrayOf(29,118,48,0,(rowBytes and 255).toByte(),(rowBytes shr 8).toByte(),(h and 255).toByte(),(h shr 8).toByte()))
        for(y in start until start+h)for(bx in 0 until rowBytes){var value=0;for(bit in 0..7){val x=bx*8+bit;if(x<dots){val pixel=bitmap.getPixel(x,y);if(((pixel shr 16) and 255)<170)value=value or (128 shr bit)}};out.write(value)}
        start+=h
      }
      out.write(byteArrayOf(27,100,options.optInt("feed",3).coerceIn(0,8).toByte()))
      if(options.optBoolean("cut"))out.write(byteArrayOf(29,86,0))
      return out.toByteArray()
    } finally {bitmap.recycle()}
  }
  override fun definition() = ModuleDefinition {
    Name("ReceiptPrinter")
    AsyncFunction("scan") { promise: Promise ->
      main.post {
        try {
          checkPermissions()
          if (scanPromise != null) error("A printer search is already running.")
          val a = adapter()
          if (!a.isEnabled) error("Turn on Bluetooth in Android Settings, then try again.")
          found.clear(); a.bondedDevices.forEach { addDevice(it) }
          if (a.isDiscovering) a.cancelDiscovery()
          scanPromise = promise
          receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context, intent: Intent) {
              try {
                if (intent.action == BluetoothDevice.ACTION_FOUND) {
                  @Suppress("DEPRECATION")
                  val d = intent.getParcelableExtra<BluetoothDevice>(BluetoothDevice.EXTRA_DEVICE)
                  if (d != null) addDevice(d)
                } else if (intent.action == BluetoothAdapter.ACTION_DISCOVERY_FINISHED) finishScan()
              } catch (e: Exception) { val pending = scanPromise; scanPromise = null; cleanupScan(); pending?.reject("ERR_SCAN", e.message, e) }
            }
          }
          val filter = IntentFilter().apply { addAction(BluetoothDevice.ACTION_FOUND); addAction(BluetoothAdapter.ACTION_DISCOVERY_FINISHED) }
          // Discovery broadcasts originate from Bluetooth system components.
          if (Build.VERSION.SDK_INT >= 33) context().registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
          else { @Suppress("DEPRECATION") context().registerReceiver(receiver, filter) }
          if (!a.startDiscovery()) {
            if (found.isNotEmpty()) finishScan() else error("Bluetooth search could not start. Pair the printer in Android Settings and retry.")
          } else {
            scanFinish = Runnable { finishScan() }; main.postDelayed(scanFinish!!, 15000)
          }
        } catch (e: Exception) {
          if (scanPromise === promise) { scanPromise = null; cleanupScan() }
          promise.reject("ERR_SCAN", e.message ?: "Could not search for printers.", e)
        }
      }
    }
    AsyncFunction("connect") { kind: String, address: String, port: Int, promise: Promise ->
      work(promise) {
        if (scanPromise != null) error("Wait for the printer search to finish.")
        closeConnection()
        try {
          if (kind == "network") {
            if (!Regex("^\\d{1,3}(\\.\\d{1,3}){3}$").matches(address) || address.split('.').any { it.toInt() > 255 } || port !in 1..65535) error("Enter a valid printer IP address and port.")
            val socket = Socket(); tcp = socket
            socket.connect(InetSocketAddress(address, port), 10000)
            socket.soTimeout = 10000; socket.tcpNoDelay = true
            target = "network:$address:$port"
          } else if (kind == "bluetooth") {
            checkPermissions(); val a = adapter()
            if (!a.isEnabled) error("Turn on Bluetooth first.")
            if (!BluetoothAdapter.checkBluetoothAddress(address)) error("Select a valid Bluetooth printer.")
            a.cancelDiscovery()
            val socket = a.getRemoteDevice(address).createRfcommSocketToServiceRecord(UUID.fromString("00001101-0000-1000-8000-00805F9B34FB"))
            bt = socket
            val timeout = watchdog.schedule({ try { socket.close() } catch (_: Exception) {} }, 12, TimeUnit.SECONDS)
            try { socket.connect() } finally { timeout.cancel(false) }
            target = "bluetooth:$address"
          } else error("Unsupported printer connection.")
          mapOf("connected" to connected(), "target" to target)
        } catch (e: Exception) { closeConnection(); throw e }
      }
    }
    AsyncFunction("writeBill") { payload: String, promise: Promise ->
      work(promise) {
        if(!connected())error("Connect to the printer first.")
        if(payload.length>400000)error("Print job is too large.")
        val bytes=billBytes(payload) // All rendering must succeed before any transmission.
        val output=tcp?.getOutputStream()?:bt?.outputStream?:error("Printer is not connected.")
        val oldTcp=tcp;val oldBt=bt
        val timeout=watchdog.schedule({try{oldTcp?.close();oldBt?.close()}catch(_:Exception){}},60,TimeUnit.SECONDS)
        try{writePaced(output,bytes);output.flush();null}
        catch(e:Exception){closeConnection();throw IllegalStateException("Printing may have started. Check the printer before retrying.",e)}
        finally{timeout.cancel(false)}
      }
    }
    AsyncFunction("status") { promise: Promise -> work(promise) { mapOf("connected" to connected(), "target" to target) } }
    AsyncFunction("disconnect") { promise: Promise -> work(promise) { closeConnection(); null } }
    AsyncFunction("write") { data: String, logoUri: String, printableDots: Int, promise: Promise ->
      work(promise) {
        if (!connected()) error("Connect to a printer first.")
        val bytes = Base64.decode(data, Base64.DEFAULT)
        if (bytes.size > 262144) error("Print job is too large.")
        // Render fully before touching printer output: logo failures cannot half-print a job.
        val logo = logoBytes(logoUri, printableDots)
        val output = tcp?.getOutputStream() ?: bt?.outputStream ?: error("Printer is not connected.")
        val oldTcp = tcp; val oldBt = bt
        val timeout = watchdog.schedule({ try { oldTcp?.close(); oldBt?.close() } catch (_: Exception) {} }, 15, TimeUnit.SECONDS)
        try { writePaced(output,logo); writePaced(output,bytes); output.flush(); null }
        catch (e: Exception) { closeConnection(); throw IllegalStateException("Printing may have started. Check the printer before retrying.", e) }
        finally { timeout.cancel(false) }
      }
    }
    OnDestroy {
      main.post { val pending = scanPromise; scanPromise = null; cleanupScan(); pending?.reject("ERR_CANCELLED", "Printer search cancelled.", null) }
      closeConnection(); io.shutdownNow(); watchdog.shutdownNow()
    }
  }
}
